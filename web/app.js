// The engine's page. One state from the server (live over server-sent events),
// drawn as one tree on the left (chat, releases with their document, thread,
// tasks, QAQC and DEPLOY, Product Knowledge, Persona Memory) and the selected
// node on the right, under one top bar; a thread has a right rail of its files,
// people and progress. The engine is paused and started in a project's Settings.
// Routes live in the hash: #/r/5.1.0/t/T3.
import { createReader, sayBtn, VOCA_VOICES, kokoroLabel, kokoroLang } from './say.js';

// Three scopes share this page: the main scope (/: the Main agent's threads and the projects), one project
// (/p/<id>/: its release engine) and the demo (/demo/: a project on made-up data).
const PROJ = location.pathname.match(/^\/p\/([^/]+)/)?.[1] ?? null;
const BASE = location.pathname.startsWith('/demo') ? '/demo' : PROJ ? `/p/${PROJ}` : '';
const DEMO = BASE === '/demo';
const HOME = !DEMO && !PROJ;

let data = null; // { mode, now, labels, config, state }
let skew = 0;
const ui = {
  route: [],
  open: new Set(['sec:projects']), // groups the owner opened (the others follow their default: isOpen)
  started: false,
  logs: {}, // agent id -> { at, lines }
  files: {}, // path -> text (knowledge, memory)
  knowledge: null, // Product Knowledge pages
  pages: {}, // document folder -> its pages
  crumb: [], actions: '', immersive: false,
  attach: [], // [{ name, path, kind: image|drawing|audio|file, img, file, scene, transcript, stt }]
  attachMenu: false, rec: null, renaming: null, // the attach menu, a voice note being recorded, the chip being renamed
  threadsOpen: false, // R&D's thread list on a phone
  // r21: both sidebars fold away on a wide screen too; the choice is kept per browser
  threadsHidden: localStorage.getItem('orch.threads') === 'closed',
  pick: null, sendMenu: false, sendBusy: false, // S5: the target the owner picked (null: the default), its menu, S1: a send in flight
  sel: {}, // question id -> { decision id -> picked option }: what the owner picked, sent only on Send
  threadFilter: 'all',
  expanded: new Set(), // long texts and folded runs the owner opened
  drawer: null, // { id, total }: the agent whose session is open on the side
  pending: false,
  last: { side: '', main: '' },
};

// B1: no browser autofill on any box (Safari's password pop-up opened over the switcher filter, C71): every input,
// textarea and editable element carries these; a one-line input also has a name with "search" in it, which Safari's
// AutoFill leaves alone. test/no-autofill.test.mjs lists every box in web/ and checks each.
const NOFILL = 'autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-form-type="other"';
// ── helpers ────────────────────────────────────────────────────────────────
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now() + skew;
function ago(t) {
  if (!t) return '-';
  const s = Math.max(0, (now() - Date.parse(t)) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function dur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
// Every time of day on the page: 24-hour HH:MM whatever the browser's language (17:42, 02:11), one helper for
// messages, remarks, questions, form answers, run logs, the offline strip and Settings > Offline (web/settings.js
// hhmm, the same rule). The browser's locale time once showed "02:11 AM" in en-US beside "saved at 17:42" (1.0.0 F15, 1.1.0 S7).
const hhmm = (t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const clock = hhmm;
// A refusal that names a time carries it as at (I6): its first HH:MM is shown in this browser's time zone, like every
// other time on the page ("already answered at 12:40" from an engine at +05:30 reads 07:10 in a UTC browser, X7).
const refusalText = (b) => { const e = String(b?.error ?? 'Failed'); const t = b?.at ? hhmm(b.at) : ''; return t ? e.replace(/\b\d{1,2}:\d{2}\b/, t) : e; };
const saveClock = hhmm;
const day = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const usd = (n) => `$${(n ?? 0).toFixed(n >= 100 ? 0 : 2)}`;
const href = (...parts) => `#/${parts.map((p) => encodeURIComponent(p)).join('/')}`;

// The owner as an actor: kind owner from 1.1.0; an engine before it, a saved offline copy and a 1.0.3 page's outbox
// say the old kind. Both are the owner and show as You (1.1.0 S3). The only place the page reads the old word.
const OLD_OWNER = 'panth'; // actor kind before 1.1.0
const isMe = (who) => who === 'owner' || who === OLD_OWNER;
const actorOf = (r) => (r === OLD_OWNER ? 'owner' : r);
const P = {
  owner: { ab: 'Y', name: 'You', pic: 'owner' }, // web/avatars/owner.svg (X3); the old file stays for cached pages
  lead: { ab: 'LD', name: 'Lead', note: 'script' },
  'product-owner': { ab: 'PO', name: 'Product owner' },
  'task-manager': { ab: 'TM', name: 'Task manager' },
  developer: { ab: 'DV', name: 'Developer team' },
  qaqc: { ab: 'QA', name: 'QAQC team' },
  main: { ab: 'MO', name: 'Main orch' },
  rnd: { ab: 'RD', name: 'R&D' },
};
const PERSONAS = ['lead', 'product-owner', 'task-manager', 'developer', 'qaqc'];
const pname = (r) => P[actorOf(r)]?.name ?? r;
// Every persona has its own picture (web/avatars/<persona>.svg): in the tree, the threads, the chat, the agents.
const avatar = (r, small = false) => `<img class="av${small ? ' sm' : ''}" src="avatars/${P[actorOf(r)] ? esc(P[actorOf(r)].pic ?? actorOf(r)) : 'lead'}.svg" alt="${esc(pname(r))}" title="${esc(pname(r))}" draggable="false">`;
const STEPS = ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge', 'achieved'];
const SHORT = { queued: 'Queued', planning: 'Planning', tasking: 'Tasking', build: 'Build', qaqc: 'QAQC', deploy: 'Deploy', knowledge: 'Knowledge', achieved: 'Achieved', patched: 'Patched', dropped: 'Dropped' };
const stageChip = (st) => `<span class="chip st" data-st="${esc(st)}">${esc(SHORT[st] ?? st)}</span>`;
// The one sign for "this waits for somebody": an agent, its task, its persona, its release.
const warn = (why = 'Waiting') => `<svg class="warn" viewBox="0 0 16 16" role="img" aria-label="${esc(why)}"><title>${esc(why)}</title><path d="M8 2.2 14.6 13.6H1.4z" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.4v3.3M8 11.6v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const statusChip = (s, why) => `<span class="chip ts" data-s="${esc(s)}">${s === 'waiting' ? warn(why) : ''}${esc(s)}</span>`;
const verdictChip = (v) => `<span class="chip vd" data-v="${esc(v ?? 'planned')}">${esc(v ?? 'planned')}</span>`;
const KIND = { lead: 'lead', note: 'note', handoff: 'handoff', remark: 'remark', decision: 'decision', lesson: 'lesson', qaqc: 'QAQC', question: 'question' };

// Markdown, as agents write it: "most of the output is md"): headings, lists (nested, numbered, tasks),
// tables, code, quotes, rules, **bold**, *italic*, ~~strike~~, `code`, links. With a release, ids lead somewhere:
// T12 the task, A30 the session, M82 the message. Everything is escaped first; only these tags come back.
function mdInline(s, r) {
  const parts = esc(s).split(/(`[^`\n]+`)/);
  return parts.map((p, i) => {
    if (i % 2) return `<code>${p.slice(1, -1)}</code>`;
    return ids(p
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|#\/[^\s)]*)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>').replace(/__([^_\n]+?)__/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>'), r);
  }).join('');
}
/** T12, A30, M82 as links (outside tags and links). */
function ids(html, r) {
  return html.split(/(<a [^>]*>.*?<\/a>|<[^>]+>)/).map((p, i) => (i % 2 ? p : p.replace(/\b([TAM])(\d+)\b/g, (x, k) => {
    if (k === 'A') return agent(x) ? `<a class="idl" href="${href('a', x)}">${x}</a>` : x;
    if (k === 'T') return r?.tasks?.some((t) => t.id === x) ? `<a class="idl" href="${href('r', r.id, 't', x)}">${x}</a>` : x;
    return r?.thread?.some((m) => m.id === x) ? `<button class="idl" data-goto="${x}">${x}</button>` : x;
  }))).join('');
}
function md(src, r = null) {
  const lines = String(src ?? '').replace(/\r/g, '').split('\n');
  let html = '';
  let code = null;
  let table = null;
  let para = null;
  let quote = null;
  const lists = []; // open lists: { tag, indent }
  const inline = (x) => mdInline(x, r);
  const closeLists = (to = 0) => { while (lists.length > to) html += `</li></${lists.pop().tag}>`; };
  const flushPara = () => { if (para != null) { html += `<p>${para}</p>`; para = null; } };
  const flushQuote = () => { if (quote != null) { html += `<blockquote>${md(quote.join('\n'), r)}</blockquote>`; quote = null; } };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((x) => !/^\s*\|?\s*:?-{2,}/.test(x)).map((x) => x.replace(/^\s*\||\|\s*$/g, '').split('|').map((c) => c.trim()));
    html += `<div class="mdt"><table><thead><tr>${rows[0].map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((x) => `<tr>${x.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    table = null;
  };
  const flush = () => { flushPara(); flushQuote(); flushTable(); };
  for (const l of lines) {
    const fence = l.match(/^\s*(```|~~~)/);
    if (code != null) { if (fence) { html += `<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`; code = null; } else code += `${l}\n`; continue; }
    if (fence) { flush(); closeLists(); code = ''; continue; }
    if (/^\s*>/.test(l)) { flushPara(); flushTable(); closeLists(); (quote ??= []).push(l.replace(/^\s*> ?/, '')); continue; }
    flushQuote();
    if (/^\s*\|/.test(l)) { flushPara(); closeLists(); (table ??= []).push(l); continue; }
    flushTable();
    if (!l.trim()) { flushPara(); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flushPara(); closeLists(); html += '<hr>'; continue; }
    const h = l.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (h) { flushPara(); closeLists(); const n = Math.min(h[1].length + 1, 6); html += `<h${n}>${inline(h[2])}</h${n}>`; continue; }
    const li = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      flushPara();
      const indent = li[1].replace(/\t/g, '    ').length;
      const tag = /\d/.test(li[2]) ? 'ol' : 'ul';
      while (lists.length && indent < lists.at(-1).indent) html += `</li></${lists.pop().tag}>`;
      const top = lists.at(-1);
      if (!top || indent > top.indent) { html += `<${tag}${tag === 'ol' && parseInt(li[2], 10) > 1 ? ` start="${parseInt(li[2], 10)}"` : ''}>`; lists.push({ tag, indent }); }
      else if (top.tag !== tag) { html += `</li></${lists.pop().tag}><${tag}>`; lists.push({ tag, indent }); }
      else html += '</li>';
      const task = li[3].match(/^\[([ xX])\]\s+(.*)$/);
      html += task ? `<li class="tk"><span class="tkb${task[1] === ' ' ? '' : ' on'}"></span>${inline(task[2])}` : `<li>${inline(li[3])}`;
      continue;
    }
    if (lists.length && /^\s+\S/.test(l)) { html += ` ${inline(l.trim())}`; continue; } // a wrapped list item
    closeLists();
    para = para == null ? inline(l.trim()) : `${para}${/ {2}$/.test(l) ? '<br>' : ' '}${inline(l.trim())}`;
  }
  if (code != null) html += `<pre><code>${esc(code)}</code></pre>`;
  flush();
  closeLists();
  return html;
}
/** A block of Markdown an agent wrote. */
const mdx = (text, r = null) => `<div class="md">${md(text, r)}</div>`;

// ── stable render: a view updates in place ─────────────────────────────────
// The page draws HTML strings; put() makes an element's children match a string while touching only what differs.
// Rows with an id or a data-key keep their element (and an iframe in them never reloads: moving or re-setting an
// iframe reloads it, so neither happens unless its src really changed). A typed field keeps its text and cursor:
// a textarea's children and an input's value are never rewritten. An element marked data-own is filled by its own
// code (the rooms' logs, the composer) and left alone here. The 10 s blink of 0.x was #main rebuilt every outbox
// flush, every iframe reloading with it.
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') || n.id || null : null);
const sameKind = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a.nodeName !== 'INPUT' || a.type === b.type);
function patch(a, b) {
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value && !(name === 'open' && a.nodeName === 'DETAILS')) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && !(name === 'open' && a.nodeName === 'DETAILS')) a.removeAttribute(name);
  if (a.nodeName === 'TEXTAREA' || a.hasAttribute('data-own')) return;
  kids(a, b);
}
function kids(from, to) {
  const keyed = new Map();
  for (const n of from.childNodes) { const k = keyOf(n); if (k && !keyed.has(k)) keyed.set(k, n); }
  let at = from.firstChild;
  for (const n of [...to.childNodes]) {
    const k = keyOf(n);
    let m = null;
    if (k) { m = keyed.get(k) ?? null; if (m && !sameKind(m, n)) m = null; if (m) keyed.delete(k); }
    else if (at && !keyOf(at) && sameKind(at, n)) m = at;
    if (!m) { from.insertBefore(n, at); continue; }
    if (m === at) at = at.nextSibling;
    else from.insertBefore(m, at);
    patch(m, n);
  }
  while (at) { const nx = at.nextSibling; at.remove(); at = nx; }
}
/** Makes el's children match html, touching only what changed. False when nothing changed at all. */
function put(el, html) {
  if (!el || el.__m === html) return false;
  const t = document.createElement('template');
  t.innerHTML = html;
  kids(el, t.content);
  el.__m = html;
  return true;
}
/** A room's log: one row per [key, html]; a row keeps its element (and its video) while its key stays. */
// D4: a message that arrives while its thread is open slides up 8 px and fades in (200 ms); never on the first draw of
// a thread and never on a redraw. A row that arrived keeps its mark (the html stays the same, so a redraw changes
// nothing and the motion never replays); opening the thread again starts with every row seen.
ui.arr = { room: null, seen: new Set(), fresh: new Set() };
function arrivals(room, keys) {
  if (ui.arr.room !== room) { ui.arr = { room, seen: new Set(keys), fresh: new Set() }; return ui.arr.fresh; }
  for (const k of keys) if (!ui.arr.seen.has(k)) { ui.arr.seen.add(k); ui.arr.fresh.add(k); }
  return ui.arr.fresh;
}
/** Rows keyed by data-key; [key, html, moves] where moves marks a message from someone else (it may arrive). */
const rows = (items, fresh = null) => items.map(([k, h, mv]) => `<div class="ri${mv && fresh?.has(k) ? ' arrive' : ''}" data-key="${esc(k)}">${h}</div>`).join('');
/** A fresh draw: a new view (another route) starts from nothing. */
function drawFresh(el, html) { el.innerHTML = html; el.__m = html; }

function toast(text, ms = 2800) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = text;
  document.body.append(t);
  setTimeout(() => t.classList.add('out'), ms - 180); // rises and fades in, fades out (D4, 180 ms)
  setTimeout(() => t.remove(), ms);
}

async function cmd(name, args) {
  if (DEMO) { toast('This is the demo: nothing changes here.'); return null; }
  let r;
  try { r = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); }
  catch { toast('The engine is not answering. Messages wait on this device; this needs the engine.'); return null; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { toast(refusalText(body)); return null; }
  return body.result;
}

// ── the outbox (web/outbox.js): a message or a form answer goes in here first and waits on this device until the
// engine has it. Entries are { id, base, kind, args, status: waiting | sending | not-delivered, reason }; the outbox
// of 0.x had { cid, name, error } instead, and the page reads both. The page redraws only when the list it shows
// really changed (ST4): the outbox of 0.x told the page after every 10 s flush, even an empty one.
const OB = window.OrchOutbox;
ui.outbox = [];
ui.obSig = '[]'; // the signature of what the page shows: nothing yet
ui.sentAns = {}; // question id -> the answer the outbox delivered, shown locked until the state says answered
ui.dropped = new Set(); // ids the owner discarded (so their leaving the list is not read as "sent")
// A message the outbox delivered (chat.send, rnd.send): its "Waiting to send" row stays until the stream brings the
// message itself, so the row changes once, waiting to sent. Without it the row was gone for about 0.3 s (1.0.0 F26).
// id -> { x: the outbox entry, msg: the message id the engine answered (when this page sent it), left: ms }
ui.sentMsg = new Map();
const BRIDGED = ['chat.send', 'rnd.send'];
const obId = (x) => x.id ?? x.cid;
const obKind = (x) => x.kind ?? x.name;
const obReason = (x) => { const r = x.reason ?? x.error ?? ''; return r ? refusalText({ error: r, at: x.reason_at }) : ''; }; // its time in this browser's zone (X7)
const obBad = (x) => x.status === 'not-delivered' || !!x.error;
async function outboxLoad() {
  if (!OB) return;
  const l = (await OB.list().catch(() => [])).filter((x) => x.base === BASE);
  // waiting and sending look the same on the page (one change to "sent", not two), so they share a signature
  const sig = JSON.stringify(l.map((x) => [obId(x), obBad(x) ? obReason(x) : 0, x.files?.some((f) => !f.path) ? 1 : 0]));
  const gone = ui.outbox.filter((x) => !l.some((y) => obId(y) === obId(x)));
  ui.outbox = l;
  for (const x of gone) {
    if (obBad(x) || ui.dropped.has(obId(x))) continue;
    if (obKind(x) === 'question.answer') ui.sentAns[x.args?.question] = x;
    else if (BRIDGED.includes(obKind(x)) && !ui.sentMsg.has(obId(x))) ui.sentMsg.set(obId(x), { x, msg: null, left: Date.now() });
  }
  obSettle(); // the message may already be in the state (the stream was faster than the outbox)
  if (sig === ui.obSig) return;
  ui.obSig = sig;
  strip();
  schedule();
}
OB?.on((e) => {
  if (BRIDGED.includes(obKind(e?.sent ?? {})) && e.sent.base === BASE && !ui.dropped.has(obId(e.sent))) ui.sentMsg.set(obId(e.sent), { x: e.sent, msg: e.result?.id ?? e.result?.message ?? null, left: Date.now() }); // rnd.send answers { session, message }
  if (obKind(e?.sent ?? {}) === 'rnd.send' && !e.sent.args.session && ui.route[0] === 'rnd' && ui.route[1] === 'new' && e.result?.session) location.hash = `#/rnd/${e.result.session}`;
  outboxLoad();
});
/** Sends a message (or a form answer) through the outbox. True when it is on its way (sent, or kept to send later). */
async function post(name, args, files = []) {
  if (DEMO) { toast('This is the demo: nothing changes here.'); return false; }
  if (!OB) return (await cmd(name, args)) ? { id: null } : false;
  // S1: no wake here: background sync is asked only once the page's own send did not get through (composeSend)
  return (await OB.put({ base: BASE, kind: name, name, args, files })) ?? true;
}
async function obDiscard(id) {
  ui.dropped.add(id);
  await (OB?.discard ?? OB?.drop)?.call(OB, id);
  outboxLoad();
}
/** Is the message of an outbox entry (or of a delivered one, bridged) in the state? S1b: by the send's own id. The
 *  engine lists every client id it applied in state.cids (lib/server.mjs once()), in the same state as the stored
 *  message, so an entry whose id is there is never drawn beside its sent copy, in any frame and whatever the page's
 *  outbox list says of its tries (1.3.1 F138). Another message with the same words, in this thread or another, never
 *  hides it (a second "ok" to an agent that left hid behind the first, F128), and a refused entry always shows until
 *  Discard or sent again. An entry with no id (queued by an older page), or an engine that lists no ids: the owner's
 *  same words in the same thread (the same recipients, the same R&D session), stored after the entry was made.
 *  Self-contained: the 1.0.3 and 1.2.x page tests lift it alone. */
function obLanded(b, st) {
  const x = b.x;
  if (!st || x.status === 'not-delivered' || x.error) return false;
  const all = [...(st.chat ?? []), ...(st.rnd?.sessions ?? []).flatMap((s) => s.messages ?? [])];
  if (b.msg && all.some((m) => m.id === b.msg)) return true; // the id the engine answered this page
  const id = x.id ?? x.cid;
  if (id && Array.isArray(st.cids)) return st.cids.some((c) => c?.cid === id);
  const to = [x.args?.to ?? []].flat().join(',');
  const mine = obKind(x) === 'rnd.send' ? (st.rnd?.sessions ?? []).find((s) => s.id === x.args?.session)?.messages ?? []
    : (st.chat ?? []).filter((m) => [m.to ?? []].flat().join(',') === to);
  const made = Date.parse(x.at ?? 0) - 60_000; // the browser's clock against the engine's
  return mine.some((m) => isMe(m.from) && m.text === x.args?.text && Date.parse(m.at) >= made);
}
/** Drops the bridge rows whose message is in the state (or that waited 2 min: a stream that far behind is broken). */
function obSettle() {
  if (!data?.state) return;
  for (const [id, b] of ui.sentMsg) if (obLanded(b, data.state) || Date.now() - b.left > 120_000) ui.sentMsg.delete(id);
}
/** What waits to send, and what was sent but is not in the state yet (shown the same: one change, to sent). Decided
 *  from the state being drawn, never from how fresh the outbox list is (S1a). */
const waiting = (pred) => [...(ui.outbox ?? []), ...[...(ui.sentMsg?.values() ?? [])].filter((b) => !(ui.outbox ?? []).some((y) => obId(y) === obId(b.x)) && !obLanded(b, data?.state)).map((b) => b.x)].filter((x) => !(BRIDGED.includes(obKind(x)) && obLanded({ x }, data?.state)) && pred(x));
const obState = (x) => (obBad(x)
  ? `<span class="obbad">Not delivered: ${esc(obReason(x))}</span> <button class="idl obdrop" data-obdrop="${esc(obId(x))}">Discard</button>`
  : '<span class="obwait"><span class="clockic">◷</span> Waiting to send</span>');
/** A message of the owner's that has not reached the engine yet. */
const pendingBubble = (x) => `<div class="bub me pend${obBad(x) ? ' bad' : ''}"><div class="bb"><div class="bt">${esc(x.args?.text ?? '')}</div>${x.files?.length ? `<div class="fchips">${x.files.map((f) => `<span class="fchip">${esc(f.name)}</span>`).join('')}</div>` : ''}<div class="bm">${obState(x)}${x.at ? ` · ${clock(x.at)}` : ''}</div></div></div>`;

// ── read-aloud (web/say.js): the voice picked on the TTS page; the demo keeps it in this browser ──
const TTS_DEFAULT = { provider: 'browser', voice: null, rate: 1 };
// The voice is one orch-wide value (1.0.1, F29): the payload carries it as orch.settings.tts, and tts.set changes only
// that. A scope's state.tts is the voice of before 1.0.0, read only from an engine whose payload has no orch.
const ttsStored = () => data?.orch?.settings?.tts ?? data?.state?.tts;
function ttsSettings() {
  if (ui.ttsPending) { // picked, not yet back from the engine
    const st = ttsStored();
    if (!DEMO && st && st.provider === ui.ttsPending.provider && (st.voice ?? null) === (ui.ttsPending.voice ?? null) && st.rate === ui.ttsPending.rate) ui.ttsPending = null;
    else return ui.ttsPending;
  }
  if (DEMO) { try { return { ...TTS_DEFAULT, ...JSON.parse(localStorage.getItem('jo.tts') ?? '{}') }; } catch { return TTS_DEFAULT; } }
  return { ...TTS_DEFAULT, ...(ttsStored() ?? {}) };
}
const reader = createReader({ base: BASE, settings: ttsSettings, toast, onState: (x) => { if (x.loading) { ui.ttsLoading = x.loading; ui.ttsVoca ??= 'loading'; } if (x.voca) ui.ttsVoca = x.voca; if (['tts', 'settings'].includes(ui.route[0])) schedule(); } });

// ── data ───────────────────────────────────────────────────────────────────
const S = () => data.state;
const rel = (id) => S().releases.find((r) => r.id === id);
const majors = () => S().releases.filter((r) => r.kind === 'major');
const patchesOf = (id) => S().releases.filter((r) => r.parent === id);
const agentsOf = (r) => S().agents.filter((a) => a.release === r.id);
// E3: running = a live session, plus an agent waiting for the owner in the room: status waiting and its talk still open
// (lib/flow.mjs leaves status waiting, talk, asks_at when its session ends there; take() marks a live one inRoom). The
// rule of lib/engine.mjs summary(), so home's card, /api/state projects[].running and this page show one number (F116).
const running = () => { const open = new Set((S().talks ?? []).filter((t) => t.status === 'open').map((t) => t.id)); return S().agents.filter((a) => a.status !== 'stopped' && (a.status === 'running' || !!a.inRoom || (a.status === 'waiting' && !!a.talk && open.has(a.talk)))); };
const isActive = (a) => ['running', 'waiting', 'resume', 'queued'].includes(a.status);
// F160 (1.2.10): lib/flow.mjs decide() returns on engine.paused before any resume or queued job, so on a paused project
// an agent with status resume or queued waits for the project, not for a free place: it reads "paused", no dock row,
// no work. An old lib/ payload without engine.paused draws as 1.2.9 (W1).
const pausedWait = (a) => !!S().engine?.paused && (a.status === 'resume' || a.status === 'queued');
const agStatus = (a) => (pausedWait(a) ? 'paused' : a.status);
const working = (a) => isActive(a) && !pausedWait(a);
// F1: after Pause, the agents with a live process still end their run (take() already made room waiters 'waiting').
const finishing = () => (S().engine?.paused ? S().agents.filter((a) => a.status === 'running').length : 0);
const pausedLine = (n) => `Paused: ${n} agent${n === 1 ? ' resumes' : 's resume'} when the project starts`;
const agent = (id) => S().agents.find((a) => a.id === id);
/** Why an agent waits, in words: the owner's answer, or a persona's on a remark. */
function waitsOn(a) {
  if (a.status === 'stopped') return a.stop_reason === 'dropped' ? `Stopped: ${a.release} was dropped` : 'Stopped'; // D8 (1.4.0): grey, never amber
  if (pausedWait(a)) return a.status === 'resume' ? 'Paused: resumes when the project starts' : 'Paused: starts when the project starts';
  if (a.status === 'resume' || a.status === 'queued') return 'Waits for a free place';
  if (a.status !== 'waiting') return '';
  if (a.question) return `Waits for your answer to ${a.question}`;
  if (a.talk) return 'Waits for you in the lead agent room';
  const r = a.release && rel(a.release);
  const ms = (a.waiting_on ?? []).map((id) => r?.thread.find((m) => m.id === id)).filter(Boolean);
  const who = [...new Set(ms.map((m) => pname(m.to)))].join(' and ');
  return ms.length ? `Waits for ${who || 'the team'} on ${ms.map((m) => m.id).join(', ')}` : 'Waiting';
}
const JOB = { intake: 'reads your brief', plan: 'release document', tasking: 'tasks, QAQC plan, release operations', deploy: 'runs the release operations', story: 'the release story', remarks: 'remarks', build: 'build', qaqc: 'QAQC', lessons: 'lessons from QAQC', knowledge: 'Product Knowledge', next: 'what comes next', bug: 'your bug', feature: 'your feature', fix: 'a job from the main orch' };
/** What an agent is on, short: "T12 Core to cloud", "QAQC: Security", "remarks". */
function jobText(a) {
  const r = a.release && rel(a.release);
  const t = r && a.task && r.tasks.find((x) => x.id === a.task);
  if (t) return `${t.id} ${t.title}`;
  if (a.aspect) return `QAQC: ${r?.qaqcPlan?.find((x) => x.id === a.aspect)?.title ?? a.aspect}`;
  return JOB[a.job] ?? a.job;
}
const spent = (a) => dur(Date.parse(a.ended_at ?? data.now) - Date.parse(a.started_at));
const money = (a) => (a.cost_usd ? usd(a.cost_usd) : '');
/** A task's chip: its status, or the warning when its agent waits. */
function taskChip(t) {
  const a = t.status === 'doing' && t.agent ? agent(t.agent) : null;
  if (a && pausedWait(a)) return statusChip('paused');
  if (a?.status === 'stopped') return statusChip('stopped');
  return a?.status === 'waiting' ? statusChip('waiting', waitsOn(a)) : statusChip(t.status);
}
/** One line an agent wrote: inline Markdown, ids that lead somewhere. Several lines: use mdx. */
const rich = (text, r) => (/\n/.test(String(text ?? '')) ? mdx(text, r) : mdInline(text, r));
/** A long text is cut to a few lines until it is opened; the choice survives redraws. */
function clamp(key, html, long) {
  if (!long) return html;
  const open = ui.expanded.has(key);
  return `<div class="clamp${open ? ' open' : ''}">${html}</div><button class="morebtn" data-expand="${esc(key)}">${open ? 'Show less' : 'Show all'}</button>`;
}
const openQs = () => S().questions.filter((q) => q.status === 'open');
const onYou = (a) => a.status === 'waiting' && !!(a.question || a.talk);
/** What waits for the owner: open forms, and agents standing in the main room (one entry per agent). */
const needs = () => { const qs = openQs(); return [...qs, ...openTalks().filter((t) => t.asks_at && !qs.some((q) => q.agent === t.agent))]; };
const openRemarks = (r) => r.thread.filter((m) => (m.kind === 'remark' || m.kind === 'decision' || m.kind === 'lesson') && m.status === 'open');
const IN_FLIGHT = ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'];
const current = () => S().releases.find((r) => IN_FLIGHT.includes(r.stage))
  ?? S().releases.find((r) => r.stage === 'queued')
  ?? [...S().releases].reverse().find((r) => r.stage === 'achieved');
const ver = (v) => v.split('.').map(Number);
// C3 (1.4.0): the roadmap's versions still to come. The first is the next feature version (nextVersion, with the
// project's real major); the rest one minor each. A dropped release is not made: it is not counted (its number is
// still skipped). It once wrote a fixed major 5 whatever the project's major.
function plannedOf(n, major, releases, from = null) {
  const made = (releases ?? []).filter((r) => r.kind === 'major' && r.stage !== 'dropped').length;
  const left = Math.max(0, (n ?? 0) - made);
  const [M, m] = ver(nextVersion(major, releases, from));
  return Array.from({ length: left }, (_, i) => `${M}.${m + i}.0`);
}
// The project's major: its setting (home's project.update writes it), else the state's copy, else none (1 then).
const projMajor = () => { const m = data.project?.settings?.major ?? S().major; return m == null || m === '' ? null : Number(m); };
const planned = () => plannedOf(S().roadmap?.n, projMajor(), S().releases, S().setup?.from);
const docRoute = (ref) => {
  let m = ref.match(/^knowledge\/releases\/([^/]+)\/qaqc\/([^/.]+)\.html$/);
  if (m) return href('r', m[1], 'q', m[2]);
  m = ref.match(/^knowledge\/releases\/([^/]+)\/(.+\.html)$/);
  if (m) return m[2] === 'index.html' ? href('r', m[1], 'doc') : href('r', m[1], 'doc', m[2]);
  return `#/k/${ref.split('/').map(encodeURIComponent).join('/')}`;
};
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const pageName = (p) => { const b = p.split('/').pop().replace(/\.html?$/, ''); return b === 'index' ? 'Overview' : b.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\bOs\b/, 'OS'); };
const docUrl = (p) => `${BASE}/doc/${p.split('/').map(encodeURIComponent).join('/')}`;
async function loadPages(dir) {
  if (ui.pages[dir] !== undefined) return;
  ui.pages[dir] = null;
  const j = await fetch(`${BASE}/api/docs?dir=${encodeURIComponent(dir)}`).then((r) => r.json()).catch(() => ({ pages: [] }));
  ui.pages[dir] = j.pages ?? [];
  $('#side').__m = '';
  schedule();
}
const pagesFor = (r) => { if (!r.doc) return []; const d = dirOf(r.doc); if (ui.pages[d] === undefined) loadPages(d); return ui.pages[d] ?? []; };

function engineState() {
  const e = S().engine;
  if (DEMO) return { cls: 'live', text: 'running · demo' };
  if (e.stopped) return { cls: 'idle', text: 'stopped · roadmap done' };
  if (e.paused) return { cls: 'idle', text: 'paused' };
  if (!e.heartbeat_at || now() - Date.parse(e.heartbeat_at) > 90_000) return { cls: 'bad', text: 'engine down' };
  if (e.rate_limited_until && Date.parse(e.rate_limited_until) > now()) return { cls: 'warn', text: `usage limit until ${clock(e.rate_limited_until)}` };
  if (e.error) return { cls: 'bad', text: 'engine error' };
  const ask = needs()[0];
  if (!running().length && ask) return { cls: 'warn', text: `waits for you · ${ago(ask.at)}` };
  return { cls: 'live', text: `running · ${running().length} agent${running().length === 1 ? '' : 's'}` };
}

// ── connection ─────────────────────────────────────────────────────────────
// Online: the stream. Offline is "the stream is lost and the engine does not answer a request": a HEAD request,
// which the service worker never answers from its cache (it serves GETs only), so a saved copy cannot pass for
// the engine. The strip says so within 5 s, with the time of the data the page shows.
let es = null;
let probing = false;
function connect() {
  es?.close();
  es = new EventSource(`${BASE}/api/stream`);
  es.onopen = () => online();
  es.onmessage = (e) => { online(); take(JSON.parse(e.data)); };
  es.onerror = () => {
    lost();
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000); // a refused stream is not retried by the browser
  };
}
async function lost() {
  if (ui.offline || probing) return;
  probing = true;
  const answers = await reachable();
  probing = false;
  if (es?.readyState === EventSource.OPEN) return;
  if (answers) { setTimeout(() => { if (es?.readyState !== EventSource.OPEN) lost(); }, 3000); return; } // the stream comes back by itself
  goOffline();
}
async function reachable() {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 3000);
  try { await fetch(`${BASE}/api/state`, { method: 'HEAD', cache: 'no-store', signal: c.signal }); return true; } catch { return false; } finally { clearTimeout(t); }
}
function goOffline() {
  if (ui.offline) return;
  ui.offline = true;
  ui.back = null;
  // The data on screen was current until now (a live page), or is the copy saved at payload.now (a cold start).
  ui.savedAt = data && !data.stale ? Date.now() : data ? Date.parse(data.now) : undefined; // undefined: still looking
  ui.media = new Map(); // what is saved offline is asked again for this offline spell (a video on screen stays: onScreen)
  // No engine and nothing on screen yet: the last state this device saved (the service worker keeps it).
  if (!data) {
    fetch(`${BASE}/api/state`).then((r) => r.json()).then((j) => { if (!data && j?.state) take({ ...j, stale: true }); else if (!data) noCopy(); }).catch(() => { if (!data) noCopy(); });
  }
  strip();
  schedule();
}
const noCopy = () => { $('#main').innerHTML = '<div class="empty">Not saved offline yet. It opens when orch is back.</div>'; ui.savedAt = null; strip(); };
function online() {
  if (!ui.offline) return;
  ui.offline = false;
  ui.back = { at: Date.now(), n: ui.outbox.filter((x) => !obBad(x)).length };
  // what failed to load while away loads again
  ui.pages = {};
  for (const k of ui.filesFailed ?? []) delete ui.files[k];
  ui.filesFailed = new Set();
  if (!HOME) loadKnowledge();
  if (ui.swOpen) loadHome();
  OB?.flush?.();
  strip();
  schedule();
}
/** The offline strip's words: savedAt is the save time (ms), null when nothing is saved for this scope, undefined
 *  while the saved copy is still being looked for (a cold start: "nothing saved" over a saved copy was F31). */
function offlineText(at, t) {
  if (at === undefined) return 'Offline';
  if (!at) return 'Offline · nothing saved on this device yet';
  return `Offline · showing what was saved at ${saveClock(at)} (${Math.max(0, Math.floor((t - at) / 60000))} min ago)`;
}
// The strip at the top of every view: offline with the data's time, then "Back online", gone 3 s after the
// last waiting item was sent.
function strip() {
  let el = $('#strip');
  if (!el) { el = document.createElement('div'); el.id = 'strip'; document.querySelector('.mainwrap')?.prepend(el); }
  let html = '';
  if (ui.offline) {
    html = `<div class="ostrip" role="status"><span class="dot bad"></span><span>${esc(offlineText(ui.savedAt, Date.now()))}</span></div>`;
  } else if (ui.back) {
    const left = ui.outbox.filter((x) => !obBad(x)).length;
    if (left) ui.back.done = null;
    else ui.back.done ??= Date.now();
    if (ui.back.done && Date.now() - ui.back.done >= 3000) ui.back = null;
    else {
      html = `<div class="ostrip back" role="status"><span class="dot ok"></span><span>Back online${left ? ` · sending ${left} waiting` : ''}</span></div>`;
      clearTimeout(ui.backT);
      ui.backT = setTimeout(strip, ui.back.done ? 3000 - (Date.now() - ui.back.done) + 20 : 1000);
    }
  }
  put(el, html);
  document.body.classList.toggle('offline', !!ui.offline);
}
setInterval(() => { if (ui.offline) strip(); }, 20_000); // the minutes count up

/** A copy of the state kept by the page for 0.x service workers (1.0.0's web/sw.js saves every scope itself). */
let keptAt = 0;
function keep(payload) {
  if (DEMO || payload.stale || !self.caches || Date.now() - keptAt < 20_000) return;
  keptAt = Date.now();
  caches.open('orch-v1').then((c) => c.put(`${BASE}/api/state`, new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } }))).catch(() => {});
}
function take(payload) {
  {
    data = payload;
    keep(payload);
    if (!HOME) data.state.rnd ??= { sessions: [], folders: [] };
    if (HOME) ui.home = { payload, at: Date.now() }; // home's own state is the switcher's list too
    // An agent that stands by in the main room (`jo room wait`) is running for the engine and waiting for the owner.
    for (const t of data.state.talks ?? []) if (t.status === 'open' && t.asks_at) { const a = agent(t.agent); if (a?.status === 'running') Object.assign(a, { status: 'waiting', talk: t.id, inRoom: true }); }
    ansSettle();
    skew = Date.parse(data.now) - Date.now();
    bell();
    if (!ui.started) {
      ui.started = true;
      const c = current();
      if (c && relOpen(c)) { ui.open.add(`tasks:${c.id}`); ui.open.add(`qaqc:${c.id}`); } // R4: its rows open by default
      readHash();
      resumeRec();
      outboxLoad();
      if (!HOME && !DEMO) setTimeout(loadHome, 1500); // the switcher's list, ready before it is opened
    }
    if (payload.stale) staleSeen(payload);
    obSettle();
    if (ui.started && OB) outboxLoad(); // S1: an entry another context sent (the service worker) leaves the list now
    schedule();
  }
}

/** The saved copy is on screen now: the strip says when it was saved at once, not at the next 20 s tick (1.0.0 F31). */
function staleSeen(payload) {
  if (!ui.offline) return goOffline();
  ui.savedAt ??= Date.parse(payload.now);
  strip();
}
/** A delivered form answer stays shown, locked, until the state says the question is no longer open. */
function ansSettle() {
  for (const q of Object.keys(ui.sentAns)) if (data.state.questions?.find((x) => x.id === q)?.status !== 'open') delete ui.sentAns[q];
}

// Never redraw under someone typing, except for the online state: the pill, Save and every button that needs the
// engine follow it whatever has focus. put() keeps the field being typed in (its id keeps the element; a typed
// input's value and a textarea are never rewritten), so the text, the cursor and the focus stay. Held until a click
// outside, the offline pill and a disabled Save once stayed 39 s after the engine was back (1.1.0 S8).
function schedule() {
  const a = document.activeElement;
  if (a?.id === 'chatText') return render(); // the main room keeps the text and the cursor, so a reply shows while they type
  if (typing(a) && ui.drawnOff === !!ui.offline) { ui.pending = true; return; }
  render();
}
/** Is el a field the owner may be typing in (any input but a file picker, or a textarea)? */
const typing = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.type !== 'file';
document.addEventListener('focusout', () => setTimeout(() => { if (ui.pending) { ui.pending = false; schedule(); } }, 60));

function openRelease(id) {
  const r = rel(id);
  if (!r) return;
  ui.open.add(`r:${r.id}`); ui.shut.delete(`r:${r.id}`);
  const mi = `mi:${String(r.id).split('.').slice(0, 2).join('.')}`;
  ui.open.add(mi); ui.shut.delete(mi);
}
function readHash() {
  if (ui.pform) ui.pform.color = null; // D4: a colour left without Save is not kept
  ui.route = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (ui.route[0] === 'a') { // a link to an agent: its session opens beside the thread it works in
    if (!data) return;
    const id = ui.route[1];
    const r = agent(id)?.release;
    ui.route = r ? ['r', r, 'thread'] : ['chat'];
    history.replaceState(null, '', href(...ui.route));
    openDrawer(id);
  }
  if (HOME && !ui.route.length) { ui.route = ['projects']; history.replaceState(null, '', '#/projects'); }
  if (!HOME && (!ui.route.length || ui.route[0] === 'agents')) { ui.route = ['chat']; history.replaceState(null, '', '#/chat'); }
  if (!HOME && data && ui.route[0] === 'chat' && !ui.route[1] && fresh()) { ui.route = ['setup']; history.replaceState(null, '', '#/setup'); } // while setup is open #/chat opens the Setup Agent // no Overview or Agents page: the main room is home
  const [a, b, c] = ui.route;
  if (data && a === 'r' && b) {
    openRelease(b);
    if (c === 't') ui.open.add(`tasks:${b}`);
    if (c === 'q') ui.open.add(`qaqc:${b}`);
  }
  document.body.classList.remove('side-open');
}
window.addEventListener('hashchange', () => { ui.opFlash = null; readHash(); ui.last.main = ''; render(); $('#main').scrollTop = 0; });

// ── frame ──────────────────────────────────────────────────────────────────
const PHONE = matchMedia('(max-width: 819.98px)'); // the left tree is a drawer below 820 px; 820 is desktop (D6)
const TLPHONE = matchMedia('(max-width: 900px)'); // R&D's threads are a drawer below this
if (localStorage.getItem('orch.side') === 'closed') document.body.classList.add('side-closed');
// X2: under 820 px the sidebar is a drawer; closed it is inert (no Tab stop lands in it). Open, Tab moves through it and
// Escape closes it with the focus back on the menu button.
function drawerInert() {
  const sb = $('#sidebar');
  if (!sb) return;
  const off = PHONE.matches && !document.body.classList.contains('side-open');
  if (sb.inert !== off) sb.inert = off;
  const mb = $('#menuBtn');
  const ex = String(PHONE.matches ? !off : !document.body.classList.contains('side-closed'));
  if (mb && mb.getAttribute('aria-expanded') !== ex) mb.setAttribute('aria-expanded', ex);
}
PHONE.addEventListener?.('change', drawerInert);
new MutationObserver(drawerInert).observe(document.body, { attributes: true, attributeFilter: ['class'] });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !PHONE.matches || !document.body.classList.contains('side-open') || ui.swOpen) return;
  document.body.classList.remove('side-open');
  drawerInert();
  $('#menuBtn')?.focus();
});
function render() {
  if (!data) return;
  drawerInert();
  ui.drawnOff = !!ui.offline; // the online state on screen (schedule() draws a change of it even while a field has focus)
  const s = S();
  // the sidebar head: brand (a project: the switcher's button), live or demo, the engine, Start
  put($('#sidehead'), headHtml());
  // tree + view: put() changes only what differs, so iframes, scroll and typed text stay
  if (!ui.dragging) put($('#side'), tree());
  ui.crumb = []; ui.actions = ''; ui.immersive = false; ui.hasRail = false;
  if (ui.room !== ui.route.join('/')) ui.arr.room = null; // a new route: every row in it counts as seen (no arrival replays)
  const main = view();
  // D3: the one top bar. A project's breadcrumb starts with its name; under 820 px the bar shows its logo and badge.
  if (!HOME && data.project?.name && ui.crumb[0]?.[0] !== esc(data.project.name)) ui.crumb.unshift([esc(data.project.name), DEMO ? '#/chat' : '#/chat']);
  const cb = ui.crumb.map(([t, to], i) => (to && i < ui.crumb.length - 1 ? `<a href="${to}">${t}</a>` : `<span>${t}</span>`)).join('<span class="sl">/</span>');
  put($('#crumbs'), cb);
  const bl = $('#barlogo');
  if (bl) put(bl, HOME ? '' : logoBadge(data.project, 'sm', badgeState(ownCounts()), { key: 'bar', asOf: ui.offline ? ui.savedAt : null }));
  document.body.classList.toggle('has-rail', !!ui.hasRail);
  if (ui.hasRail && railData()) ui.actions = `${ui.actions}${railButton()}`; // A4: only where a rail is drawn
  put($('#actions'), ui.actions);
  $('#main').classList.toggle('immersive', ui.immersive);
  const m = $('#main');
  const room = ui.route.join('/');
  const newView = ui.room !== room; // another route: drawn fresh; the same route: updated in place
  if (newView || main !== ui.last.main) {
    const log = $('#chatlog');
    // A chat opens at its newest message and follows it; scrolled up, it stays where the owner reads.
    const atBottom = !log || newView || !ui.hold && log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const logTop = log?.scrollTop ?? 0;
    ui.room = room;
    ui.hold = false;
    const st = m.scrollTop;
    if (newView) drawFresh(m, main);
    else put(m, main);
    if (!newView) m.scrollTop = st;
    ui.last.main = main;
    const nl = $('#chatlog');
    syncRoom();
    syncRnd();
    if (nl && (newView || atBottom)) nl.scrollTop = atBottom ? nl.scrollHeight : logTop;
    if (newView && ui.route[0] === 'chat' && ui.route[1]) setTimeout(() => goToMsg(ui.route[1]), 0); // #/chat/C51: the R&D card's Sent chip
    syncJump();
    syncForms();
  } else { syncRoom(); syncRnd(); }
  syncRail();
  mounts();
  bindParts();
  drawer();
  if (ui.swOpen) renderSwitcher();
  after();
}

// ── the tree ───────────────────────────────────────────────────────────────
const chev = (key) => `<button class="tw${ui.open.has(key) ? ' open' : ''}" data-toggle="${esc(key)}" aria-label="Open or close"><svg viewBox="0 0 12 12"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
const sel = (...parts) => ui.route.join('/') === parts.join('/');
function node({ key = null, to, depth = 0, icon = '', label, sub = '', right = '', on = false, cls = '', tip = '' }) {
  return `<div class="node${on ? ' on' : ''} ${cls}" style="--d:${depth}">${key ? chev(key) : '<span class="tw-sp"></span>'}<a href="${to}"${tip ? ` title="${esc(tip)}"` : ''}>${icon}<span class="lbl">${label}</span>${sub ? `<span class="sub">${sub}</span>` : ''}</a>${right ? `<span class="rt">${right}</span>` : ''}</div>`;
}
const ICON = {
  rnd: '<svg viewBox="0 0 16 16"><path d="M6 2h4M6.8 2v4L3 12.6A1 1 0 0 0 3.9 14h8.2a1 1 0 0 0 .9-1.4L9.2 6V2M4.8 10h6.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  home: '<svg viewBox="0 0 16 16"><path d="M2.5 7 8 2.5 13.5 7v6.5h-4v-4h-3v4h-4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  chat: '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  doc: '<svg viewBox="0 0 16 16"><path d="M4 2h5.5L12 4.5V14H4z M9.5 2v2.5H12 M6 7.5h4M6 10h4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  thread: '<svg viewBox="0 0 16 16"><circle cx="4.5" cy="5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="11.5" cy="5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="8" cy="11" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6 6.2 7 9.4M10 6.2 9 9.4" stroke="currentColor" stroke-width="1.2"/></svg>',
  tasks: '<svg viewBox="0 0 16 16"><path d="M3 4h2M3 8h2M3 12h2M7 4h6M7 8h6M7 12h6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  qaqc: '<svg viewBox="0 0 16 16"><path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z M5.8 8.2l1.6 1.6 3-3.2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 2h5.5L12 4.5V14H4z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  agents: '<svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  spk: '<svg viewBox="0 0 16 16"><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M10.4 5.6a3.4 3.4 0 0 1 0 4.8M12.2 3.8a6 6 0 0 1 0 8.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  deploy: '<svg viewBox="0 0 16 16"><path d="M9.5 2.5c2.3.2 3.8 1.7 4 4L9 11 5 7zM5 7 2.5 7.5 4 9.5M9 11l-.5 2.5-2-1.5M6.2 9.8 3.5 12.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="10.4" cy="5.6" r="1" fill="currentColor"/></svg>',
  pulse: '<svg viewBox="0 0 16 16"><path d="M1.5 8.5h3l1.5-4 3 8 1.5-4h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  grid: '<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="9" width="4.5" height="4.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  gear: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
};
const ic = (k) => `<span class="ic">${ICON[k]}</span>`;
const count = (n, cls = '') => (n ? `<span class="cnt ${cls}">${n}</span>` : '');

// ── groups in the sidebar (R&D, a release, DEV, QAQC, DEPLOY, Memory) ─────────
// A group is always drawn, open or closed, so its rows open and close by height (D4, 160 ms). A closed group's rows
// are inert: not reached by Tab. Open or closed: ui.open (the owner opened it), ui.shut (the owner closed one that is
// open by default), else its default. R&D and Memory are kept per project on this device (N1).
ui.shut = new Set();
const GROUPS_KEY = `orch.groups.${PROJ ?? (DEMO ? 'demo' : 'home')}`;
try { const g = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? 'null'); if (g) { for (const k of g.open ?? []) ui.open.add(k); for (const k of g.shut ?? []) ui.shut.add(k); } } catch {}
// R4: a minor row (mi:1.2) or a release row (r:1.2.3) the owner opened or closed is kept too, with the stage of that
// release (the minor's newest) when it was toggled; once that stage changes the toggle is dropped and the default holds.
const RELKEY = (k) => /^(r|mi):/.test(k);
const KEPT = (k) => k === 'sec:rnd' || k === 'sec:memory' || RELKEY(k);
ui.relStage = {};
try { const g = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? 'null'); if (g?.stages && typeof g.stages === 'object') ui.relStage = { ...g.stages }; for (const k of [...ui.open, ...ui.shut]) if (RELKEY(k) && !(k in ui.relStage)) { ui.open.delete(k); ui.shut.delete(k); } } catch {}
const isOpen = (k, dflt = false) => ui.open.has(k) || (!ui.shut.has(k) && dflt);
const keptKey = (k) => KEPT(k) && (!RELKEY(k) || k in ui.relStage);
function saveGroups() {
  try { localStorage.setItem(GROUPS_KEY, JSON.stringify({ open: [...ui.open].filter(keptKey), shut: [...ui.shut].filter(keptKey), stages: ui.relStage })); } catch {}
}
function toggleGroup(k, dflt = false) {
  if (isOpen(k, dflt)) { ui.open.delete(k); ui.shut.add(k); } else { ui.open.add(k); ui.shut.delete(k); }
  if (RELKEY(k) && data) ui.relStage[k] = keyStage(S().releases, k) ?? null;
  if (KEPT(k)) saveGroups();
}
/** The stage a minor (its newest release) or a release has now. */
function keyStage(releases, k) {
  if (k.startsWith('r:')) return (releases ?? []).find((r) => r.id === k.slice(2))?.stage;
  return minorsOf(releases).find((g) => `mi:${g.minor}` === k)?.top.stage;
}
/** Toggles whose release moved to another stage since: dropped (R4). */
function relForget(releases) {
  let n = 0;
  for (const [k, st] of Object.entries(ui.relStage)) if (keyStage(releases, k) !== st) { delete ui.relStage[k]; ui.open.delete(k); ui.shut.delete(k); n += 1; }
  if (n) saveGroups();
}
const CHEV = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
/** A group: its head (a chevron and a name that may be a link) and its rows. */
function group({ key, open, depth = 0, label, to = null, right = '', on = false, cls = '', body = '', tip = '' }) {
  const name = to ? `<a class="gname" href="${to}"${tip ? ` title="${esc(tip)}" aria-label="${esc(tip)}"` : ''}>${label}</a>` : `<button class="gname" type="button" data-toggle="${esc(key)}" aria-expanded="${open}">${label}</button>`;
  return `<div class="grp${open ? ' open' : ''} ${cls}" data-key="g:${esc(key)}"><div class="node gh${on ? ' on' : ''}" style="--d:${depth}"><button class="tw${open ? ' open' : ''}" type="button" data-toggle="${esc(key)}" aria-expanded="${open}" aria-label="Open or close">${CHEV}</button>${name}${right ? `<span class="rt">${right}</span>` : ''}</div><div class="gb"${open ? '' : ' inert'}><div class="gbi">${body}</div></div></div>`;
}

// ── the status badge on a project logo (N3) ────────────────────────────────
// The first that holds wins: something waits for the owner (amber, the number), agents run (green, the number),
// paused (grey, a pause mark); running with no agent, off and setting up show none. Over 99 it says 99+.
const cap99 = (n) => (n > 99 ? '99+' : String(n));
const agentsWord = (n) => `${n} agent${n === 1 ? '' : 's'} running`;
function badgeState({ waiting = 0, running = 0, paused = false, enabled = true, setup = false } = {}) {
  if (waiting > 0) return { s: 'wait', n: cap99(waiting), tip: `${waiting} waiting for you${running > 0 ? ` · ${agentsWord(running)}` : ''}` };
  if (running > 0) return { s: 'run', n: cap99(running), tip: agentsWord(running) };
  if (paused && enabled !== false && !setup) return { s: 'paused', n: '', tip: 'Paused' };
  return null;
}
// It pulses once when its waiting count goes up, never on page load (D4, 400 ms): the pulse is in the html for 450 ms,
// so a redraw in between keeps it and the next one after takes it off.
ui.badgeN = new Map();
ui.pulseUntil = new Map();
function badgePulse(key, st) {
  const n = st?.s === 'wait' ? parseInt(st.n, 10) : 0;
  const was = ui.badgeN.get(key);
  ui.badgeN.set(key, n);
  if (was !== undefined && n > was) { ui.pulseUntil.set(key, Date.now() + 450); setTimeout(() => schedule(), 470); }
  return (ui.pulseUntil.get(key) ?? 0) > Date.now();
}
/** The badge's html: st from badgeState; asOf (offline) greys it and ends the tooltip with "as of 17:42". */
function badge(st, { key = null, asOf = null } = {}) {
  if (!st) return '';
  const tip = asOf ? `${st.tip} as of ${hhmm(asOf)}` : st.tip;
  const pulse = key && badgePulse(key, st);
  return `<span class="badge${asOf ? ' stale' : ''}${pulse ? ' pulse' : ''}" data-s="${st.s}" title="${esc(tip)}" role="img" aria-label="${esc(tip)}">${st.s === 'paused' ? '<i></i><i></i>' : esc(st.n)}</span>`;
}
/** A project's logo with its badge (sidebar row, top bar, switcher rows, home cards). */
const logoBadge = (p, cls, st, opts) => `<span class="lgw">${plogo(p, cls)}${badge(st, opts)}</span>`;
/** This project's own counts, from its own live state (the sidebar row and the top bar). */
function ownCounts() {
  const s = S();
  // 1.7.0 N5: the engine's own needs list (forms, talks, R&D, restart due, stopped) when it sends one, else today's count
  return { waiting: Array.isArray(data.needs) ? data.needs.length : needs().length + leadWaiting().length, running: running().length, paused: !!s.engine?.paused, finishing: finishing(), enabled: data.project?.enabled !== false, setup: fresh() };
}
/** Another project's counts, from home's summary of it (I4): its needs list (1.7.0 N5), else waiting ?? asks (an old lib/ has no waiting). */
const homeCounts = (p) => ({ waiting: Array.isArray(p.needs) ? p.needs.length : p.waiting ?? p.asks ?? 0, running: p.running ?? 0, paused: !!p.paused, enabled: p.enabled !== false, setup: !!p.setup });

// ── R&D messages to a Lead room (I2): absent before the owner restarts onto 1.2.0, then no cards and no counts ──
const leadMsgs = () => (Array.isArray(S().leadMessages) ? S().leadMessages : []);
const leadWaiting = (thread = null) => leadMsgs().filter((m) => m.status === 'waiting' && (thread == null || m.thread === thread));

// ── Lead room unread (N1, M262): messages from anyone but the owner, newer than the newest the owner saw there on
// this device. Kept per project in localStorage, no server state; 0 on a first visit; opening the room sets it to 0.
const SEEN_KEY = `orch.seen.${PROJ ?? (DEMO ? 'demo' : 'home')}`;
const roomMsgs = () => (S().chat ?? []).filter((m) => !isMe(m.from) && !['join', 'leave'].includes(m.kind));
function unreadCount(msgs, seen) {
  if (seen == null) return 0;
  return msgs.filter((m) => Date.parse(m.at) > Date.parse(seen)).length;
}
const newestAt = (msgs) => msgs.reduce((t, m) => (!t || Date.parse(m.at) > Date.parse(t) ? m.at : t), null);
function leadUnread() {
  const msgs = roomMsgs();
  let seen = null;
  try { seen = localStorage.getItem(SEEN_KEY); } catch {}
  const top = newestAt(msgs);
  // first visit, or the room is open: what is there now counts as seen
  // (an empty room on a first visit stores the epoch, so its first messages count)
  if (seen == null || (ui.route[0] === 'chat' && top && seen !== top)) {
    try { localStorage.setItem(SEEN_KEY, top ?? new Date(0).toISOString()); } catch {}
    return 0;
  }
  return unreadCount(msgs, seen);
}

// ── the tree ──────────────────────────────────────────────────────────────
function releaseNodes(r, depth) {
  const k = `r:${r.id}`;
  const open = isOpen(k, relOpen(r)); // R4: in flight or queued
  const done = r.tasks.filter((t) => t.status === 'done').length;
  const or = openRemarks(r).length;
  const live = agentsOf(r).filter((a) => a.status === 'running').length;
  const d = depth + 1;
  let body = '';
  if (r.doc) {
    const pages = pagesFor(r);
    const dk = `doc:${r.id}`;
    if (pages.length > 1) {
      const sub = pages.slice(1).map((p) => { const f = p.slice(dirOf(r.doc).length + 1); return node({ to: href('r', r.id, 'doc', f), depth: d + 1, label: esc(pageName(p)), on: sel('r', r.id, 'doc', f), cls: 'leaf' }); }).join('');
      body += group({ key: dk, open: isOpen(dk), depth: d, label: `${ic('doc')}<span class="lbl">Release document</span>`, to: href('r', r.id, 'doc'), right: `<span class="n">${pages.length} pages</span>`, on: sel('r', r.id, 'doc'), body: sub });
    } else body += node({ to: href('r', r.id, 'doc'), depth: d, icon: ic('doc'), label: 'Release document', on: sel('r', r.id, 'doc') });
  }
  body += node({ to: href('r', r.id, 'thread'), depth: d, icon: ic('thread'), label: 'Thread', right: `${agentsOf(r).filter((a) => a.status === 'waiting').map((a) => warn(`${a.id}: ${waitsOn(a)}`)).slice(0, 1).join('')}${live ? `<span class="cnt live" title="${live} working">${live}</span>` : ''}${or ? `<span title="${or} open">${count(or, 'hot')}</span>` : ''}<span class="n">${r.thread.length}</span>`, on: sel('r', r.id, 'thread') });
  if (r.tasks.length) {
    const tk = `tasks:${r.id}`;
    const rows = r.tasks.map((t) => node({ to: href('r', r.id, 't', t.id), depth: d + 1, label: `<span class="tid">${esc(t.id)}</span>${esc(t.title)}`, tip: `${t.id} ${t.title}`, right: taskChip(t), on: sel('r', r.id, 't', t.id), cls: 'leaf' })).join('');
    body += group({ key: tk, open: isOpen(tk, r.stage === 'build'), depth: d, label: `${ic('tasks')}<span class="lbl">DEV</span>`, to: href('r', r.id, 'tasks'), right: `<span class="n">${done}/${r.tasks.length}</span>`, on: sel('r', r.id, 'tasks'), body: rows });
  }
  // 1.7.0 P4: a Quick release has TEST instead of QAQC and DEPLOY; a Normal one only its behaviour row (a 1.7.0 lib/)
  const quick = !!data?.qaqcModes && modeOf(r) === 'quick';
  const plan = (r.qaqcPlan ?? []).filter((a) => !data?.qaqcModes || aspectsOf(modeOf(r)).includes(a.id));
  if (quick) body += testGroup(r, d);
  else if (plan.length) {
    const qk = `qaqc:${r.id}`;
    const rows = plan.map((a) => { const run = r.qaqc.find((q) => q.aspect === a.id); return node({ to: href('r', r.id, 'q', a.id), depth: d + 1, label: esc(a.title), right: run ? (run.status === 'done' ? verdictChip(run.verdict) : statusChip('doing')) : verdictChip(null), on: sel('r', r.id, 'q', a.id), cls: 'leaf' }); }).join('');
    body += group({ key: qk, open: isOpen(qk, r.stage === 'qaqc'), depth: d, label: `${ic('qaqc')}<span class="lbl">QAQC</span>`, to: href('r', r.id, 'qaqc'), right: `<span class="n">${r.qaqc.filter((q) => q.status === 'done' && plan.some((a) => a.id === q.aspect)).length}/${plan.length}</span>`, on: sel('r', r.id, 'qaqc'), body: rows });
  }
  if (!quick && (r.tasks.length || r.ops)) body += deployGroup(r, d);
  const title = r.kind === 'patch' ? `Patch of ${r.parent}` : r.title;
  return group({ key: k, open, depth, label: `<span class="lbl"><b class="v">v${esc(ver(r.id)[2] ?? r.id)}</b> <span class="muted">${esc(title)}</span></span>`, to: href('r', r.id, 'doc'), tip: `${r.id} ${title}`, right: stageChip(r.stage), on: sel('r', r.id) && !ui.route[2], cls: `rel${r.kind === 'patch' ? ' patch' : ''}`, body });
}
// R2 (C68): versions nest under their minor: one row per MAJOR.MINOR ("1.2.x", the title of its .0, the chip of its
// newest release), newest first; inside it one v row per release, newest patch first. No roadmap bar (R1).
const relOpen = (r) => IN_FLIGHT.includes(r.stage) || r.stage === 'queued';
function minorsOf(releases) {
  const by = new Map();
  for (const r of releases ?? []) {
    const v = String(r.id).split('.');
    const minor = v.length >= 2 ? `${v[0]}.${v[1]}` : String(r.id);
    if (!by.has(minor)) by.set(minor, []);
    by.get(minor).push(r);
  }
  const num = (x) => String(x).split('.').map((n) => Number(n) || 0);
  const cmp = (a, b) => { const x = num(a); const y = num(b); return y[0] - x[0] || y[1] - x[1] || (y[2] ?? 0) - (x[2] ?? 0); };
  return [...by.entries()].map(([minor, rels]) => {
    rels.sort((a, b) => cmp(a.id, b.id));
    const zero = rels.find((r) => num(r.id)[2] === 0) ?? rels.at(-1);
    return { minor, label: `${minor}.x`, title: zero.kind === 'patch' ? `Patch of ${zero.parent}` : zero.title, rels, top: rels[0] };
  }).sort((a, b) => cmp(`${a.minor}.0`, `${b.minor}.0`));
}
/** R2-R4: the minor rows. Open by default: the minor of a release in flight; with none in flight, the newest one. */
function minorNodes(releases) {
  const gs = minorsOf(releases);
  const any = (releases ?? []).some(relOpen);
  return gs.map((g, i) => {
    const k = `mi:${g.minor}`;
    const open = isOpen(k, any ? g.rels.some(relOpen) : i === 0);
    return group({ key: k, open, depth: 0, label: `<span class="lbl"><b class="v">${esc(g.label)}</b> <span class="muted">${esc(g.title)}</span></span>`, to: href('r', g.top.id, 'doc'), tip: `${g.label} ${g.title}: newest ${g.top.id}`, right: stageChip(g.top.stage), cls: 'minor', body: g.rels.map((r) => releaseNodes(r, 1)).join('') });
  }).join('');
}
// N2: DEPLOY is a group like DEV and QAQC: done / total, one row per release operation with its state chip. Before
// the deploy stage the rows say todo and the group is closed by default; at the deploy stage it opens.
const OP_CHIP = { done: 'done', failed: 'failed', running: 'doing', todo: 'todo' };
function opState(r, o) {
  if (o.status === 'done' || o.status === 'failed') return o.status;
  if (r.stage === 'deploy' && (o.status === 'running' || o.status === 'doing')) return 'running';
  return 'todo';
}
function deployGroup(r, d) {
  const ops = r.ops ?? [];
  const k = `deploy:${r.id}`;
  const rows = ops.length
    ? ops.map((o) => { const st = opState(r, o); return node({ to: href('r', r.id, 'deploy', o.id), depth: d + 1, label: `<span class="tid">${esc(o.id)}</span>${esc(o.title)}`, tip: `${o.id} ${o.title}`, right: `<span class="chip ts" data-s="${OP_CHIP[st]}">${st}</span>`, on: sel('r', r.id, 'deploy', o.id), cls: 'leaf' }); }).join('')
    : `<div class="node ghost" style="--d:${d + 1}"><span class="tw-sp"></span><span class="lbl">No operations planned</span></div>`;
  return group({ key: k, open: isOpen(k, ['deploy', 'knowledge', 'achieved'].includes(r.stage)), depth: d, label: `${ic('deploy')}<span class="lbl">DEPLOY</span>`, to: href('r', r.id, 'deploy'), right: `<span class="n">${ops.filter((o) => o.status === 'done').length}/${ops.length}</span>`, on: sel('r', r.id, 'deploy'), body: rows });
}

// The sidebar head. Home: orch itself. A project: the way back to every project, the project, its engine.
const LOGO = '<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" style="fill:var(--surface)"/><circle cx="16" cy="16" r="9" fill="none" style="stroke:var(--accent)" stroke-width="2.4"/><circle cx="16" cy="7" r="3.2" style="fill:var(--accent)"/><circle cx="23.8" cy="20.5" r="2.2" style="fill:var(--build)"/><circle cx="8.2" cy="20.5" r="2.2" style="fill:var(--planning)"/></svg>';
// A colour picker needs a hex value: the accent token as the browser computed it (D1: no hex colour in app.js).
const accentHex = () => (typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() : '') || '';
/** A project's logo: its picture, or its emoji / letters on its colour. */
function plogo(p, cls = '') {
  if (!p) return LOGO;
  if (p.logo?.file) return `<img class="plogo ${cls}" src="/logo/${encodeURIComponent(p.id)}?v=${p.logo.v ?? 0}" alt="" draggable="false">`;
  const t = p.logo?.text ?? (p.name ?? '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase();
  return `<span class="plogo ${cls}" style="--pc:${esc(p.color ?? 'var(--accent)')}" aria-hidden="true">${esc(t)}</span>`;
}
function headHtml() {
  if (HOME) {
    const off = ui.offline ? `<span class="pill offl" title="The engine does not answer. What you send waits on this device and goes out when it is back."><span class="dot bad"></span>offline${ui.outbox?.length ? ` · ${ui.outbox.length} waiting` : ''}</span>` : '';
    return `<a class="brand" href="#/projects">${LOGO}<span>orch</span><small>${esc(data.owner ?? '')}</small></a>
      <div class="row gap8">${off || `<span class="pill" id="engine"><span class="dot ok"></span>${(data.projects ?? []).filter((p) => p.live && !p.paused).length} running</span>`}<span class="grow"></span><a class="pill lnk" href="/docs/" target="_blank" rel="noopener">Docs</a><a class="pill lnk" href="/demo/">Demo</a></div>`;
  }
  // N1 row 1: the project's logo with its badge (N3), its name and a chevron that opens the switcher (N4).
  const p = data.project;
  const lb = logoBadge(p, '', badgeState(ownCounts()), { key: 'own', asOf: ui.offline ? ui.savedAt : null });
  if (DEMO) return `<a class="brand" href="#/chat">${lb}<span class="ell">${esc(p?.name ?? 'Project')}</span></a>`;
  return `<button class="brand swbtn" id="swBtn" type="button" aria-haspopup="true" aria-expanded="${ui.swOpen ? 'true' : 'false'}" aria-controls="switcher" title="Switch project">${lb}<span class="ell">${esc(p?.name ?? 'Project')}</span><svg class="swchev" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
}
const NEEDS = 'Needs orch to be running';
// What waits for the engine instead of waiting on this device: everything but messages and form answers.
const ONLINE_ONLY = '#startBtn,[data-engine],[data-endtalk],[data-psave],[data-parchive],[data-pdelete],[data-pstar],[data-rndpin],[data-rndmove],[data-rndmoveto],[data-rndmovenew],[data-foldnew],[data-foldname],[data-folddel],[data-rndstop],[data-rnddel],[data-rndname],[data-ttsprov],[data-ttsvoice],[data-ttsrate]';

// ── the project switcher: every project, one click away (a project page only) ──
// The list is home's: the same order as home #/projects, archived ones never listed. It comes from home's
// /api/state (saved offline like any scope), and while the list is open home's stream keeps its rows live; a row
// whose status did not change is not redrawn.
ui.home = null; // { payload, at } home's state, once read
ui.swOpen = false;
ui.swFilter = '';
let homeEs = null;
async function loadHome() {
  if (HOME || DEMO) return;
  ui.homeErr = false;
  try {
    const r = await fetch('/api/state');
    const j = await r.json();
    if (!j?.state) throw new Error('no state');
    ui.home = { payload: j, at: Date.now() };
  } catch { if (!ui.home) ui.homeErr = true; }
  if (ui.swOpen) renderSwitcher();
  if (data?.state && (leadMsgs().length || (S().chat ?? []).some((m) => m.from === 'rnd'))) { ui.last.main = ''; schedule(); } // the R&D cards name the other projects
}
function homeStream(on) {
  if (!on) { homeEs?.close(); homeEs = null; return; }
  if (homeEs || HOME || DEMO) return;
  homeEs = new EventSource('/api/stream');
  homeEs.onmessage = (e) => { try { ui.home = { payload: JSON.parse(e.data), at: Date.now() }; ui.homeErr = false; } catch { return; } if (ui.swOpen) renderSwitcher(); };
}
/** A project's line in the switcher, from home's summary of it. */
function projectLine(p) {
  if (p.enabled === false) return 'Off';
  if (p.setup) return 'Setting up';
  if (p.paused) return 'Paused';
  const r = p.release?.stage === 'dropped' ? null : p.release; // D8: a dropped release is never the project's release
  if (r && ['achieved', 'patched'].includes(r.stage)) return `Last: ${r.id} achieved`;
  if (r) return `${r.id} · ${r.stage}`;
  return 'No release yet';
}
const swList = () => (ui.home?.payload?.projects ?? []).filter((p) => !p.archived);
// N4: home's order, starred first in their drag order, a divider "Others", then the rest; archived never listed.
// No starred project: one list, no labels. All starred: the "Starred" label and no divider. The filter keeps the
// split: matches under their label, a label with no match hides.
function swSplit(all, f = '') {
  const m = f ? all.filter((p) => String(p.name ?? p.id).toLowerCase().includes(f)) : all;
  const st = m.filter((p) => p.starred);
  const rest = m.filter((p) => !p.starred);
  const anyStar = all.some((p) => p.starred);
  const out = [];
  if (anyStar && st.length) out.push({ label: 'Starred' }, ...st);
  if (anyStar && st.length && rest.length) out.push({ divider: 'Others' });
  else if (anyStar && !st.length && rest.length) out.push({ label: 'Others' });
  out.push(...rest);
  return out;
}
function swRows() {
  const all = swList();
  const cur = all.find((p) => p.id === PROJ) ?? { ...(data.project ?? {}), id: PROJ };
  const f = ui.swFilter.trim().toLowerCase();
  const list = !ui.home ? [cur] : swSplit(all, f);
  const asOf = ui.offline && ui.home ? ui.home.payload?.now ?? ui.home.at : null;
  const row = (p) => {
    if (p.label) return `<div class="swg" data-key="swg:${esc(p.label)}">${esc(p.label)}</div>`;
    if (p.divider) return `<div class="swd" data-key="swd">${esc(p.divider)}</div>`;
    const on = p.id === PROJ;
    const to = `/p/${encodeURIComponent(p.id)}/#/${p.setup ? 'setup' : 'chat'}`;
    const c = on && data?.state ? ownCounts() : homeCounts(p);
    const w = c.waiting;
    return `<a class="swrow${on ? ' on' : ''}" data-key="sw:${esc(p.id)}" href="${to}"${on ? ' aria-current="page"' : ''}>${logoBadge(p, 'sm', badgeState(c), { key: `sw:${p.id}`, asOf })}<span class="swt"><b class="ell">${esc(p.name ?? p.id)}</b><span class="ell">${esc(projectLine(p))}</span></span>${w ? `<span class="swbadge">${cap99(w)} waiting</span>` : ''}${on ? '<svg class="swok" viewBox="0 0 16 16" aria-label="Current project"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ''}</a>`;
  };
  let out = '';
  if (ui.home && all.length > 8) out += `<div class="swf" data-key="swf"><input id="swFilter" type="search" name="search-projects" placeholder="Filter projects" aria-label="Filter projects" ${NOFILL} spellcheck="false"></div>`;
  const none = ui.home && f && !list.some((p) => p.id);
  out += `<div class="swlist" data-key="swlist">${list.map(row).join('')}${none ? '<div class="swnone">No project matches.</div>' : ''}${!ui.home ? (ui.homeErr ? '<div class="swnone">Could not load the projects. <button class="idl" data-swretry="1">Retry</button></div>' : '<div class="swnone">Loading projects</div>') : ''}</div>`;
  out += `<div class="swextra" data-key="swextra"><a class="swrow x" href="/#/projects">${ic('grid')}<span class="swt"><b>All projects</b></span></a><a class="swrow x" href="/#/projects/new"><span class="ic">${PLUS}</span><span class="swt"><b>New project</b></span></a></div>`;
  if (ui.offline && ui.home) out += `<div class="swfoot" data-key="swfoot">Status as of ${saveClock(ui.home.payload?.now ?? ui.home.at)}</div>`;
  return out;
}
function renderSwitcher() {
  let el = $('#switcher');
  if (!el) { el = document.createElement('div'); el.id = 'switcher'; el.className = 'switcher'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Switch project'); document.body.append(el); void getComputedStyle(el).opacity; } // C5: a style to start from, so the first open after a load moves too (1.2.0 F65)
  // Opens with a fade and a scale from 0.98 at its top edge, closes the same (D4, 160 ms): the element stays, its
  // class changes; closed it is inert, so Tab never lands in it.
  el.classList.toggle('open', ui.swOpen);
  el.toggleAttribute('inert', !ui.swOpen);
  if (el.getAttribute('aria-hidden') !== String(!ui.swOpen)) el.setAttribute('aria-hidden', String(!ui.swOpen));
  if (!ui.swOpen) return;
  const b = $('#swBtn')?.getBoundingClientRect();
  if (b && !SHEET.matches) { el.style.left = `${Math.max(8, b.left)}px`; el.style.top = `${b.bottom + 6}px`; }
  else { el.style.left = ''; el.style.top = ''; }
  put(el, swRows());
}
const SHEET = matchMedia('(max-width: 699px)'); // the switcher is a sheet from the top below this
function openSwitcher() {
  if (DEMO || HOME) return;
  ui.swOpen = true;
  ui.swFilter = '';
  document.body.classList.add('sw-open');
  homeStream(true);
  if (!ui.home || ui.offline) loadHome();
  render();
  renderSwitcher();
  const f = $('#swFilter');
  if (f) { f.value = ''; f.focus(); } else $('#switcher .swrow')?.focus();
}
function closeSwitcher(back = true) {
  if (!ui.swOpen) return;
  ui.swOpen = false;
  document.body.classList.remove('sw-open');
  homeStream(false);
  renderSwitcher();
  render();
  if (back) $('#swBtn')?.focus();
}
document.addEventListener('input', (e) => {
  if (e.target.id !== 'swFilter') return;
  ui.swFilter = e.target.value;
  renderSwitcher();
});
document.addEventListener('keydown', (e) => {
  if (!ui.swOpen) return;
  const el = $('#switcher');
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closeSwitcher(); }
  if (e.key === 'Enter' && e.target.id === 'swFilter') {
    e.preventDefault();
    const first = el.querySelector('.swlist .swrow');
    if (first) { closeSwitcher(false); location.href = first.href; }
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const l = [...el.querySelectorAll('#swFilter, .swrow')];
    const i = l.indexOf(document.activeElement);
    const n = e.key === 'ArrowDown' ? Math.min(l.length - 1, i + 1) : Math.max(0, i - 1);
    e.preventDefault();
    l[n]?.focus();
  }
}, true);
document.addEventListener('click', (e) => {
  if (e.target.closest('#swBtn')) { e.preventDefault(); return ui.swOpen ? closeSwitcher() : openSwitcher(); }
  if (e.target.closest('[data-swretry]')) { ui.homeErr = false; renderSwitcher(); return loadHome(); }
  if (!ui.swOpen) return;
  const row = e.target.closest('#switcher .swrow');
  if (row) { if (!e.metaKey && !e.ctrlKey && !e.shiftKey) closeSwitcher(false); return; } // the link itself navigates
  if (!e.target.closest('#switcher')) { const a = document.activeElement; closeSwitcher(!a || a === document.body || !!a.closest?.('#switcher')); }
}, true);
addEventListener('resize', () => { if (ui.swOpen) renderSwitcher(); });

// ── the agents' threads, in the tree: starred on top (drag to order), then folders, then the rest ──
ui.foldShut = new Set(JSON.parse(localStorage.getItem('orch.folds') ?? '[]'));
const FOLDER = '<svg viewBox="0 0 16 16"><path d="M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3A1 1 0 0 0 2 4.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
const WAND = '<svg viewBox="0 0 16 16"><path d="m2.5 13.5 8-8M9 4l1.5-1.5 3 3L12 7M11 1.5v1M14.5 5h-1M3.5 3.5l.7.7M6 1.5v1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MOVE = '<svg viewBox="0 0 16 16"><path d="M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3A1 1 0 0 0 2 4.5zM6 9h4.5M9 7.5 10.5 9 9 10.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const PLUS = '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const agentName = () => (HOME ? 'Main agent' : SETUP() ? 'Setup Agent' : 'R&amp;D');
function sideThread(x, cur, depth, pinned) {
  const on = ui.route[0] === 'rnd' && x === cur;
  const name = ui.renamingThread === x.id
    ? `<input class="tname" id="threadName" data-threadname="${esc(x.id)}" value="${esc(x.title ?? '')}" aria-label="Thread name" spellcheck="false" name="search-thread" ${NOFILL}>`
    : `<a href="#/rnd/${esc(x.id)}" title="${esc(x.title ?? x.id)}"><span class="lbl">${esc(x.title ?? 'New thread')}</span></a>`;
  const busy = x.status === 'running' ? '<i class="typing in"><i></i><i></i><i></i></i>' : '';
  const rw = HOME ? 0 : leadWaiting(x.id).length; // R2: its waiting R&D messages, in amber
  const amber = rw ? `<span class="cnt hot" title="${rw} R&amp;D message${rw === 1 ? '' : 's'} wait for you">${cap99(rw)}</span>` : '';
  const menu = ui.moveMenu === x.id ? `<div class="mmenu" role="menu"><div class="faint small">Move to</div>${(S().rnd.folders ?? []).map((f) => `<button data-rndmoveto="${esc(f.name)}" data-sid="${esc(x.id)}"${x.folder === f.name ? ' class="on"' : ''}>${FOLDER}${esc(f.name)}</button>`).join('')}<button data-rndmoveto="" data-sid="${esc(x.id)}"${!x.folder ? ' class="on"' : ''}>No folder</button><button data-rndmovenew="${esc(x.id)}">${PLUS}New folder…</button></div>` : '';
  return `<div class="node trow thr${on ? ' on' : ''}" style="--d:${depth}" data-tid="${esc(x.id)}"${pinned ? '' : ' draggable="true"'}>${pinned ? `<span class="tgrip" data-grip="${esc(x.id)}" title="Drag to reorder" aria-hidden="true">${GRIP}</span>` : '<span class="tw-sp"></span>'}${name}
    <span class="rt">${busy}${amber}<span class="tacts"><button class="tb${x.pinned != null ? ' on' : ''}" data-rndpin="${esc(x.id)}" title="${x.pinned != null ? 'Unstar' : 'Star: keep it on top'}" aria-label="Star">${STAR(x.pinned != null)}</button><button class="tb" data-rndmove="${esc(x.id)}" title="Move to a folder" aria-label="Move">${MOVE}</button><button class="tb" data-rndname="${esc(x.id)}" title="Rename" aria-label="Rename">${PEN}</button><button class="tb" data-rnddel="${esc(x.id)}" title="Delete" aria-label="Delete">${BIN}</button></span></span></div>${menu}`;
}
function threadTree() {
  const all = rndSessions();
  const cur = ui.route[0] === 'rnd' ? rndCur() : null;
  const folders = S().rnd?.folders ?? [];
  let out = '';
  const pins = all.filter((x) => x.pinned != null).sort((a, b) => a.pinned - b.pinned);
  if (pins.length) out += `<div class="tpins" id="tpins">${pins.map((x) => sideThread(x, cur, 0, true)).join('')}</div>`;
  for (const f of folders) {
    const kids = all.filter((x) => x.pinned == null && x.folder === f.name);
    const shut = ui.foldShut.has(f.name);
    const live = kids.some((x) => x.status === 'running');
    out += `<div class="node tfold" style="--d:0" data-folder="${esc(f.name)}"><button class="tw${shut ? '' : ' open'}" data-fold="${esc(f.name)}" aria-label="Open or close"><svg viewBox="0 0 12 12"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><a data-fold="${esc(f.name)}"><span class="ic">${FOLDER}</span><span class="lbl">${esc(f.name)}</span></a><span class="rt">${live ? '<i class="typing in"><i></i><i></i><i></i></i>' : ''}<span class="n">${kids.length}</span><span class="tacts"><button class="tb" data-foldname="${esc(f.name)}" title="Rename the folder" aria-label="Rename">${PEN}</button><button class="tb" data-folddel="${esc(f.name)}" title="Delete the folder (its threads stay)" aria-label="Delete">${BIN}</button></span></span></div>`;
    if (!shut) out += kids.map((x) => sideThread(x, cur, 1, false)).join('') || '<div class="node ghost" style="--d:1"><span class="tw-sp"></span><span class="lbl">Drag a thread here</span></div>';
  }
  const rest = all.filter((x) => x.pinned == null && (!x.folder || !folders.some((f) => f.name === x.folder)));
  out += `<div class="tloose" data-folder="">${rest.map((x) => sideThread(x, cur, 0, false)).join('')}</div>`;
  // the last row starts a new thread (N1: "New R&D thread"; home: a new Main agent thread)
  out += node({ to: '#/rnd/new', icon: `<span class="ic plus">${PLUS}</span>`, label: HOME ? 'New thread' : 'New R&amp;D thread', on: sel('rnd', 'new'), cls: 'newag', tip: `A new thread with the ${HOME ? 'Main agent' : 'R&D agent'}`, right: HOME ? `<button class="tb" data-foldnew="1" title="New folder" aria-label="New folder">${FOLDER}</button>` : '' });
  return out;
}

function tree() {
  return HOME ? homeTree() : projectTree();
}
function homeTree() {
  const ps = (data.projects ?? []).filter((p) => !p.archived);
  let out = '<div class="tree">';
  const asks = ps.reduce((n, p) => n + (p.waiting ?? p.asks ?? 0), 0);
  out += node({ key: 'sec:projects', to: '#/projects', icon: ic('grid'), label: 'Projects', on: sel('projects'), cls: 'chatnode', right: `${asks ? `<span title="${asks} waiting for you">${count(asks, 'hot')}</span>` : ''}<span class="n">${ps.length}</span>` });
  if (ui.open.has('sec:projects')) {
    // Starred projects first, in the order the owner drags them into; then the rest. Each group reorders by its grip.
    const row = (p) => `<div class="node trow proj" style="--d:1" data-pid="${esc(p.id)}"><span class="tgrip" data-grip="${esc(p.id)}" title="Drag to reorder" aria-hidden="true">${GRIP}</span><a href="/p/${encodeURIComponent(p.id)}/">${logoBadge(p, 'sm', badgeState(homeCounts(p)), { key: `h:${p.id}`, asOf: ui.offline ? data.now : null })}<span class="lbl">${esc(p.name)}</span></a><span class="rt">${!p.enabled ? '<span class="n pz">off</span>' : ''}<span class="tacts"><button class="tb${p.starred ? ' on' : ''}" data-pstar="${esc(p.id)}" title="${p.starred ? 'Unstar' : 'Star: keep it on top'}" aria-label="Star">${STAR(p.starred)}</button></span></span></div>`;
    const st = ps.filter((p) => p.starred);
    const rest = ps.filter((p) => !p.starred);
    if (st.length) out += `<div class="pgroup starred">${st.map(row).join('')}</div>`;
    if (st.length && rest.length) out += '<div class="psep"></div>';
    out += `<div class="pgroup">${rest.map(row).join('')}</div>`;
  }
  out += node({ to: '#/settings', icon: ic('gear'), label: 'Settings', on: ui.route[0] === 'settings', tip: 'Model, team size, voice, voice notes, bell, offline, address: for every project' });
  out += '<div class="sep"></div>';
  out += threadTree();
  return out + '</div>';
}
// N1: the project sidebar, top to bottom: the project row (in the head), Lead room (or Setup Agent), R&D, Releases,
// Memory, then Knowledge, Activity, Settings. No engine pill and no Pause button: the badge (N3) says how it runs
// and Settings > Engine (N5) pauses and starts it.
function projectTree() {
  const s = S();
  const n = s.roadmap?.n;
  const ach = majors().filter((r) => ['achieved', 'patched'].includes(r.stage) && (r.stage === 'achieved' || patchesOf(r.id).some((p) => p.stage === 'achieved'))).length;
  const waitMark = openTalks().some((t) => t.asks_at) ? warn('An agent waits for you') : '';
  const unread = leadUnread();
  const chip = unread ? `<span class="cnt" title="${unread} unread">${cap99(unread)}</span>` : '';
  let out = '<div class="tree">';
  if (fresh()) out += node({ to: '#/setup', icon: `<span class="ic">${WAND}</span>`, label: 'Setup Agent', right: `${waitMark}${setupSession()?.status === 'running' ? '<i class="typing in"><i></i><i></i><i></i></i>' : chip}`, on: sel('setup'), cls: 'chatnode', tip: 'Sets the project up: branches, versions, Product Knowledge. The Lead room opens when it is done.' });
  else out += node({ to: '#/chat', icon: ic('chat'), label: 'Lead room', right: `${waitMark}${chip}`, on: sel('chat'), cls: 'chatnode' });
  // R&D: one row per thread, its waiting R&D messages in amber; the last row starts a new thread
  const rw = leadWaiting().length;
  out += group({ key: 'sec:rnd', open: isOpen('sec:rnd', true), label: `${ic('rnd')}<span class="lbl">R&amp;D</span>`, right: `${rw ? `<span class="cnt hot" title="${rw} R&amp;D message${rw === 1 ? '' : 's'} wait for you">${cap99(rw)}</span>` : ''}${DEMO ? '' : `<button class="tb" data-foldnew="1" title="New folder" aria-label="New folder">${FOLDER}</button>`}`, cls: 'sec-rnd', body: threadTree() });
  out += '<div class="sep"></div>';
  // releases
  const up = planned();
  relForget(s.releases);
  let rb = '';
  if (up.length) rb += `<div class="node ghost" style="--d:0"><span class="tw-sp"></span><span class="lbl">${up.length} more planned · ${esc(up[0])}${up.length > 1 ? ` to ${esc(up.at(-1))}` : ''}</span></div>`;
  rb += minorNodes(s.releases);
  if (!s.releases.length) rb += '<div class="node ghost" style="--d:0"><span class="tw-sp"></span><span class="lbl">No release yet</span></div>';
  out += group({ key: 'sec:releases', open: isOpen('sec:releases', true), label: '<span class="lbl">Releases</span>', right: n ? `<span class="faint small">roadmap ${ach} of ${n}</span>` : '', cls: 'sec-head', body: rb });
  // Persona Memory: closed by default, just above the bottom rows; not shown while no persona has a memory file
  if (ui.memHas === true) out += group({ key: 'sec:memory', open: isOpen('sec:memory'), label: '<span class="lbl">Memory</span>', cls: 'sec-head', body: PERSONAS.map((p) => node({ to: href('m', p), depth: 1, icon: avatar(p, true), label: esc(pname(p)), sub: p === 'lead' ? 'script' : '', on: sel('m', p) })).join('') });
  // the bottom rows
  out += '<div class="sep"></div>';
  out += node({ to: '#/k/', icon: ic('doc'), label: 'Knowledge', on: ui.route[0] === 'k' });
  out += node({ to: '#/activity', icon: ic('pulse'), label: 'Activity', on: sel('activity') });
  if (DEMO) { const tt = ttsSettings(); out += node({ to: '#/tts', icon: ic('spk'), label: 'TTS', sub: esc(TTS_NAME[tt.provider] ?? tt.provider), on: sel('tts') }); }
  out += node({ to: '#/settings', icon: ic('gear'), label: 'Settings', right: s.engine?.paused ? '<span class="pdot" title="The engine is paused" aria-label="The engine is paused"></span>' : '', on: sel('settings') });
  return out + '</div>';
}


// ── views ──────────────────────────────────────────────────────────────────
function view() {
  const [a, b, c, d] = ui.route;
  if (HOME) {
    // A link from before projects (#/r/5.0.3, #/knowledge): it belongs to the default project, when one is set.
    if (a && !['rnd', 'projects', 'tts', 'settings'].includes(a) && data.defaultProject) { location.replace(`/p/${encodeURIComponent(data.defaultProject)}/${location.hash}`); return ''; }
    if (a === 'settings') return settingsView();
    if (a === 'tts') { history.replaceState(null, '', '#/settings/voice'); ui.route = ['settings', 'voice']; return settingsView(); } // the old TTS page is the Voice section now
    if (a === 'rnd') return rndView();
    if (a === 'projects' && b === 'new') return projectForm(null);
    if (a === 'projects' && b && c === 'edit') return projectForm((data.projects ?? []).find((p) => p.id === b) ?? null, b);
    return projectsView();
  }
  if (a === 'tts' && !DEMO) { location.replace('/#/settings/voice'); return ''; } // voice is set for every project on home
  if (a === 'settings' && !DEMO) return projectForm(data.project, data.project?.id, true);
  if (a === 'settings') { crumbs(['Settings']); return `<div class="page pform"><div class="rhead"><div><h1 class="tight">Settings</h1><span class="muted">The demo: nothing changes here.</span></div></div>${engineSection()}${orchWideLine()}</div>`; }
  if (!a) return chatView(); // readHash sends '#/' to the main room
  if (a === 'chat') return chatView();
  if (a === 'rnd' || a === 'setup') return rndView();
  if (a === 'r') {
    const r = rel(b);
    if (!r) return empty(`No release ${esc(b)}.`);
    if (!c) return releaseView(r);
    if (c === 'doc') return docView(r, ui.route.slice(3).join('/'));
    if (c === 'thread') return threadView(r);
    if (c === 'tasks') return tasksView(r);
    if (c === 'qaqc') return qaqcView(r);
    if (c === 'test') return testView(r);
    if (c === 'deploy') {
      if (d && ui.opFlash?.key !== `${r.id}/${d}`) { ui.opFlash = { key: `${r.id}/${d}`, until: Date.now() + 2000 }; setTimeout(() => { document.getElementById(`op-${d}`)?.scrollIntoView({ block: 'center' }); }, 0); setTimeout(() => schedule(), 2050); }
      return deployView(r);
    }
    if (c === 't') return taskView(r, r.tasks.find((t) => t.id === d));
    if (c === 'q') return aspectView(r, d);
  }
  if (a === 'k') return fileView(ui.route.slice(1).join('/'));
  if (a === 'm') return memoryView(b, c);
  if (a === 'activity') return activityView();
  if (a === 'tts') return ttsView();
  return empty('Nothing here.');
}
const empty = (t) => `<div class="empty">${t}</div>`;
// The crumb bar sits above every view; a view names its place and the bar draws it.
function crumbs(...items) { ui.crumb = items; return ''; }

// How one release moves, for the empty overview: who does what, in order.
function flowGuide() {
  const steps = [
    ['product-owner', 'Release document', 'HTML with a video, tables and mockups: every expectation testable'],
    ['task-manager', 'Tasks and QAQC plan', 'the biggest parallel blocks; product gaps go back to the product owner'],
    ['developer', 'Build', 'every unblocked task at once, with tests'],
    ['lead', 'Commit', 'the release\'s paths only; QAQC reviews that commit'],
    ['qaqc', 'QAQC', 'one agent per aspect; every failure with where and proof'],
    ['developer', 'Lessons', 'after a QAQC report with a real failure (broken, data or security), or a real owner bug.'],
    ['product-owner', 'Product Knowledge', 'brought up to date with what was built'],
    ['lead', 'Tag and ship', 'v5.N.M, then pushed; failures open patch 5.N.(M+1) instead'],
  ];
  return `<section><h3 class="h">How a release moves</h3><ol class="flowguide">${steps.map(([p, t, d]) => `<li>${avatar(p, true)}<div><b>${t}</b><span>${d}</span></div></li>`).join('')}</ol></section>`;
}
function overview() {
  crumbs(['Overview']);
  const s = S();
  const c = current();
  const qs = needs();
  const n = s.roadmap?.n;
  const cost = s.agents.reduce((x, a) => x + (a.cost_usd ?? 0), 0);
  let out = '<div class="page">';
  if (!c && !n) {
    return `${out}<div class="hero"><div class="kicker">Nothing yet</div><h1>Tell the lead what to build</h1><p class="muted">Open the <a href="#/chat">lead agent room</a>, attach the zip of the repository and the verdicts, and send it as a feature. Then press Start: the product owner reads it, asks you questions here, and sets the roadmap.</p></div>${personaStrip()}${flowGuide()}</div>`;
  }
  out += `<div class="hero"><div class="row between wrap"><div><div class="kicker">Roadmap</div><h1>${n ? `${majors().filter((r) => r.stage === 'achieved' || patchesOf(r.id).some((p) => p.stage === 'achieved')).length} of ${n} releases achieved` : 'Roadmap not set yet'}</h1></div>
    <div class="stats"><div><b>${s.agents.length}</b><span>agent runs</span></div><div><b>${running().length}</b><span>working now</span></div><div><b>${usd(cost)}</b><span>spent</span></div></div></div>
</div>`;
  if (qs.length) {
    out += `<a class="callout" href="#/chat">${avatar(qs[0].role ?? qs[0].from)}<div><b>${qs.length === 1 ? `${esc(short(qs[0].role ?? qs[0].from, qs[0].agent))} waits for you in the lead agent room` : `${qs.length} agents wait for you in the lead agent room`}</b><div class="muted">${esc(qs[0].topic ?? qs[0].text)}</div></div><span class="go">Answer</span></a>`;
  }
  if (c) {
    const fly = [c, ...patchesOf(c.id)].reverse().find((r) => IN_FLIGHT.includes(r.stage)) ?? c;
    const done = fly.tasks.filter((t) => t.status === 'done').length;
    out += `<section class="card big"><div class="row between wrap"><div><div class="kicker">${fly.stage === 'achieved' ? 'Last achieved' : 'In flight'}</div>
      <h2><a href="${href('r', fly.id)}"><span class="v">${esc(fly.id)}</span> ${esc(fly.kind === 'patch' ? `Patch of ${fly.parent}` : fly.title)}</a></h2>
      <p class="muted goal">${esc(fly.goal)}</p></div>${stageChip(fly.stage)}</div>
      ${stepper(fly)}
      <div class="row wrap gap16 meta">
        <span>${data.labels[fly.stage] ?? ''}</span>
        ${fly.tasks.length ? `<span><b>${done}/${fly.tasks.length}</b> tasks done</span>` : ''}
        ${fly.qaqcPlan?.length ? `<span><b>${fly.qaqc.filter((q) => q.status === 'done').length}/${fly.qaqcPlan.length}</b> QAQC aspects</span>` : ''}
        ${openRemarks(fly).length ? `<a href="${href('r', fly.id, 'thread')}" class="hot"><b>${openRemarks(fly).length}</b> open in the thread</a>` : ''}
      </div>
      ${fly.tasks.length ? dag(fly, true) : ''}
    </section>`;
  }
  out += personaStrip();
  out += agentSections(S().agents);
  const recent = s.chat.filter((m) => !['join', 'leave'].includes(m.kind)).slice(-4);
  if (recent.length) out += `<section><h3 class="h">Lead agent room <a class="more" href="#/chat">open</a></h3><div class="mini-chat">${recent.map((m) => bubble(m, true)).join('')}</div></section>`;
  return out + '</div>';
}

function personaStrip() {
  const live = running();
  const by = (p) => live.filter((a) => a.role === p).length;
  const waiting = (p) => S().agents.filter((a) => a.role === p && a.status === 'waiting');
  const cells = PERSONAS.map((p) => {
    const k = p === 'lead' ? 0 : by(p);
    const w = waiting(p);
    const note = p === 'lead' ? 'script · passes messages' : [k ? `${k} working` : '', w.length ? `${w.length} waiting${w.some(onYou) ? ' on you' : ''}` : ''].filter(Boolean).join(' · ') || 'idle';
    return `<a class="pcell${k ? ' on' : ''}${w.length ? ' wait' : ''}" data-p="${p}" href="${href('m', p)}">${avatar(p)}<div><b>${esc(pname(p))}${w.length ? warn(w.map((a) => `${a.id}: ${waitsOn(a)}`).join('\n')) : ''}</b><span>${note}</span></div></a>`;
  });
  return `<section><h3 class="h">The team</h3><div class="pstrip">${cells.join('<span class="arrow"></span>')}</div></section>`;
}

function stepper(r) {
  const order = STEPS;
  const at = r.stage === 'patched' ? order.indexOf('qaqc') : order.indexOf(r.stage);
  const cells = order.map((st, i) => {
    const span = r.stages?.[st];
    let state = 'todo';
    if (r.stage === 'achieved' || i < at) state = 'done';
    else if (i === at) state = r.stage === 'patched' ? 'bad' : 'now';
    if (r.stage === 'patched' && i > at) state = 'skip';
    const time = span ? dur((span.ended_at ? Date.parse(span.ended_at) : now()) - Date.parse(span.started_at)) : '';
    const label = r.stage === 'patched' && i === at ? 'QAQC failed' : SHORT[st];
    return `<div class="step" data-state="${state}" data-st="${st}"><i></i><b>${label}</b><span>${state === 'done' || state === 'now' || state === 'bad' ? time : ''}</span></div>`;
  });
  const tail = r.stage === 'patched' ? patchesOf(r.id).map((p) => `<a class="patchlink" href="${href('r', p.id)}">patched by ${esc(p.id)} ${stageChip(p.stage)}</a>`).join('') : '';
  return `<div class="stepper">${cells.join('')}</div>${tail ? `<div class="row wrap">${tail}</div>` : ''}`;
}

/** The agents at work ("On it now"), then those a paused project holds ("Paused", F160 P3). */
function agentSections(l) {
  const on = l.filter(working), held = l.filter(pausedWait);
  return `${on.length ? `<section><h3 class="h">On it now</h3><div class="agents">${on.map(agentCard).join('')}</div></section>` : ''}${held.length ? `<section><h3 class="h">Paused</h3><div class="agents">${held.map(agentCard).join('')}</div></section>` : ''}`;
}
/** A release's own view also lists the agents its drop stopped ("Stopped", 1.4.0 D8), grey. */
function stoppedSection(l) {
  const gone = l.filter((a) => a.status === 'stopped');
  return gone.length ? `<section><h3 class="h">Stopped</h3><div class="agents">${gone.map(agentCard).join('')}</div></section>` : '';
}
function releaseView(r) {
  const parent = r.parent && rel(r.parent);
  const ag = agentsOf(r);
  const cost = ag.reduce((x, a) => x + (a.cost_usd ?? 0), 0);
  let out = `<div class="page">${crumbs(['Releases', '#/'], [esc(r.id)])}
    <div class="rhead"><div><h1><span class="v">${esc(r.id)}</span> ${esc(r.kind === 'patch' ? 'Patch' : r.title)}</h1>
    <p class="muted goal">${esc(r.goal)}</p>
    <div class="row wrap gap8">${stageChip(r.stage)}<span class="chip">${r.kind}</span>${parent ? `<a class="chip link" href="${href('r', parent.id)}">patch of ${esc(parent.id)}</a>` : ''}<span class="faint">opened ${ago(r.created_at)} · ${ag.length} agent runs · ${usd(cost)}</span></div></div></div>
    ${stepper(r)}
    <div class="tiles">
      ${r.doc ? `<a class="tile" href="${href('r', r.id, 'doc')}">${ic('doc')}<b>Release document</b><span>by the product owner</span></a>` : `<div class="tile dim">${ic('doc')}<b>Release document</b><span>not written yet</span></div>`}
      <a class="tile" href="${href('r', r.id, 'thread')}">${ic('thread')}<b>Thread</b><span>${r.thread.length} messages${openRemarks(r).length ? ` · <em class="hot">${openRemarks(r).length} open</em>` : ''}</span></a>
      <a class="tile" href="${href('r', r.id, 'tasks')}">${ic('tasks')}<b>DEV</b><span>${r.tasks.filter((t) => t.status === 'done').length} of ${r.tasks.length} done</span></a>
      <a class="tile" href="${href('r', r.id, 'qaqc')}">${ic('qaqc')}<b>QAQC</b><span>${r.qaqc.filter((q) => q.status === 'done').length} of ${r.qaqcPlan?.length ?? 0} checked</span></a>
      <a class="tile" href="${href('r', r.id, 'deploy')}">${ic('deploy')}<b>DEPLOY</b><span>${deployLine(r)}</span></a>
    </div>${agentSections(agentsOf(r))}${stoppedSection(agentsOf(r))}`;
  if (r.failures?.length) out += `<section class="card"><h3 class="h">This patch fixes</h3>${failureList(r.failures)}</section>`;
  if (r.story) out += `<section class="card"><h3 class="h">How ${esc(r.id)} went <span class="faint">by the task manager · ${ago(r.story.at)}</span></h3><p>${esc(r.story.text)}</p><div class="qvideo">${mediaFrame(mediaUrl(r.story.video), `The story of ${esc(r.id)}`)}</div></section>`;
  else if (['achieved', 'patched'].includes(r.stage) && !r.no_story) out += `<section class="card"><h3 class="h">How ${esc(r.id)} went</h3><p class="faint">The task manager is making the release story video.</p></section>`;
  if (r.notes) out += `<section class="card ok"><h3 class="h">Release notes</h3><p>${esc(r.notes)}</p></section>`;
  const found = r.qaqc.flatMap((q) => q.failures ?? []);
  if (found.length) out += `<section class="card bad"><h3 class="h">QAQC found ${found.length}, with proof${r.lessons_at ? ' <span class="chip">developers learned from it</span>' : r.lessonsDue?.length ? ' <span class="chip">lessons due</span>' : ''}</h3>${failureList(found)}</section>`;
  out += opsCard(r);
  if (r.git) out += gitCard(r);
  if (r.tasks.length) out += `<section><h3 class="h">Task tree</h3>${dag(r)}</section>`;
  if (r.qaqcPlan?.length) out += `<section><h3 class="h">QAQC</h3>${aspectGrid(r)}</section>`;
  return out + '</div>';
}

// The release operations: what production needs, planned by the task manager, run by a developer only after QAQC passed.
function opsCard(r) {
  const ops = r.ops ?? [];
  if (!ops.length && !r.ops_none && !r.carried_ops?.length) return '';
  const when = r.stage === 'deploy' ? 'running now' : r.stages?.deploy?.ended_at ? `done ${ago(r.stages.deploy.ended_at)}` : r.stage === 'patched' ? 'never ran: QAQC failed, the patch plans them again' : 'run once QAQC passes';
  const st = (o) => `<span class="chip ts" data-s="${o.status === 'done' ? 'done' : o.status === 'failed' ? 'failed' : r.stage === 'deploy' ? 'doing' : 'todo'}">${esc(o.status ?? 'todo')}</span>`;
  return `<section class="card ops"><h3 class="h">Release operations <span class="faint">by the task manager · ${esc(when)}</span></h3>
    ${r.ops_none ? `<p class="faint">Nothing changes in production: ${esc(r.ops_none)}</p>` : ''}
    ${ops.map((o) => `<div class="oprow${opFlash(r, o) ? ' flash' : ''}" id="op-${esc(o.id)}">${st(o)}<div class="grow"><b><span class="mono">${esc(o.id)}</span> ${esc(o.title)}</b><div class="opwhat mono">${esc(o.what)}</div>${o.verify ? `<div class="faint small">Check: ${esc(o.verify)}</div>` : ''}${o.note ? `<div class="opnote">${o.agent ? `<a class="mono" href="${href('a', o.agent)}">${esc(o.agent)}</a> ` : ''}${esc(o.note)}</div>` : ''}</div></div>`).join('')}
    ${r.carried_ops?.length ? `<div class="faint small opcar">Handed over from ${esc([...new Set(r.carried_ops.map((o) => o.from))].join(', '))}, never ran: ${r.carried_ops.map((o) => `${esc(o.from)}/${esc(o.id)} ${esc(o.title)}`).join(' · ')}</div>` : ''}</section>`;
}

// N2: a DEPLOY row opens #/r/<v>/deploy/<O1>: that operation is scrolled to and marked for 2 s. The mark is in the
// html (ui.opFlash), not a class set on a live node a redraw would take off (1.0.0 F34).
const opFlash = (r, o) => ui.opFlash?.key === `${r.id}/${o.id}` && ui.opFlash.until > Date.now();
// What the lead did in git: the build commit QAQC reviewed, the tag, the ship.
function gitCard(r) {
  const g = r.git;
  const row = (label, x, body) => x ? `<div class="gitrow" data-s="${esc(x.status)}"><span class="chip ts" data-s="${x.status === 'done' ? 'done' : x.status === 'failed' ? 'failed' : 'todo'}">${esc(x.status)}</span><b>${label}</b><span class="grow">${body}</span><span class="faint">${x.at ? ago(x.at) : ''}</span></div>${x.error ? `<div class="gitrow err mono">${esc(x.error)}</div>` : ''}` : '';
  return `<section class="card"><h3 class="h">Git</h3>
    ${row('Build commit', g.build, g.build?.sha ? `<span class="mono">${esc(g.build.sha.slice(0, 9))}</span> <span class="faint">what QAQC reviewed</span>` : g.build?.status === 'due' ? 'when QAQC starts' : '<span class="faint">nothing new</span>')}
    ${row('Tag and ship', g.ship, g.ship?.tag ? `<span class="mono">${esc(g.ship.tag)}</span> at <span class="mono">${esc((g.ship.sha ?? '').slice(0, 9))}</span>${g.ship.shipped ? ` <span class="faint">shipped: ${esc(g.ship.cmd ?? '')}</span>` : ''}` : 'when achieved')}</section>`;
}

// Documents fill the whole view: the crumb bar above, the document below, nothing else.
function frame(src, title) {
  ui.immersive = true;
  const st = savedOffline(src);
  if (st !== 'yes') return empty(st === 'no' ? 'Not saved offline yet. It opens when orch is back.' : 'Looking for the saved copy');
  ui.actions = `<a class="btn small" href="${src}" target="_blank" rel="noopener">Open in a tab</a>`;
  return `<iframe class="docframe" title="${esc(title)}" src="${src}" allow="fullscreen *; autoplay *" allowfullscreen></iframe>`;
}
function docView(r, page) {
  const head = docHead(r);
  if (!r.doc) {
    if (!head) return empty('The product owner has not written this release document yet.');
    crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['Release document']);
    return `<div class="page">${head}${empty('No document yet.')}</div>`;
  }
  const dir = dirOf(r.doc);
  const p = page ? `${dir}/${page}` : r.doc;
  crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['Release document', page ? href('r', r.id, 'doc') : null], ...(page ? [[esc(pageName(p))]] : []));
  return head + frame(docUrl(p), `${r.id} release document`);
}

// ── 1.4.0 D7, D8: drop a release. The head of the release document view: for a release not achieved, patched or
// dropped, its title and stage with "Drop release" (only when the engine says releaseDrop: an old lib/ has no
// release.drop, W1); for a dropped one, a grey banner with when, by whom, the stage it was in and the reason. ──
const DROPPABLE = ['queued', 'planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'];
const canDrop = (r) => !!data?.releaseDrop && !DEMO && !HOME && DROPPABLE.includes(r?.stage);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "28 Dec" in this browser's zone, the date beside hhmm(). */
const dayMon = (t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const droppedText = (d) => `Dropped at ${hhmm(d.at)} on ${dayMon(d.at)} by You. It was in ${d.stage}.`;
const OWNER_MARK_OFF = 'Restart orch at normal priority to drop a release or set a new major.';
function docHead(r) {
  if (r.stage === 'dropped') return `<div class="dochead"><div class="dhtitle"><span class="v">${esc(r.id)}</span> ${esc(r.kind === 'patch' ? `Patch of ${r.parent}` : r.title)} · ${esc(SHORT.dropped)}</div>${r.dropped ? `<div class="dropban" id="dropBan" tabindex="-1" role="note"><p>${esc(droppedText(r.dropped))}</p>${r.dropped.why ? `<blockquote>${esc(r.dropped.why)}</blockquote>` : ''}</div>` : ''}</div>`;
  // 1.7.0 P2, P3, P5: the mode chip beside the stage and Change after it (a 1.7.0 lib/ only); the stopped banner on top
  const modes = !!data?.qaqcModes && !DEMO && !HOME;
  if (!canDrop(r) && !modes) return '';
  const off = !!ui.offline;
  const block = !modes ? '' : off ? NEEDS : data?.markOff ? QMODE_MARK_OFF : '';
  const chip = modes ? `${qmodeChipHtml(r)}${canChangeMode(r) ? `<button type="button" class="btn link qchange" id="qmodeBtn" data-qmode="${esc(r.id)}"${block ? ` aria-disabled="true" title="${esc(block)}"` : ''}>Change</button>` : ''}` : '';
  return `${modes ? stoppedBanner(r) : ''}<div class="dochead"><div class="dhtitle"><span class="v">${esc(r.id)}</span> ${esc(r.kind === 'patch' ? `Patch of ${r.parent}` : r.title)} · ${esc(SHORT[r.stage] ?? r.stage)}</div>${chip}${canDrop(r) ? `<button type="button" class="btn dropbtn" id="dropBtn" data-drop="${esc(r.id)}"${off ? ` aria-disabled="true" title="${NEEDS}"` : ''}>Drop release</button>` : ''}</div>`;
}
/** What the drop stops (M798 2): its agents running, queued, due a resume or waiting; the open questions they asked. */
function dropCounts(v) {
  const ag = S().agents.filter((a) => a.release === v);
  const ids = new Set(ag.map((a) => a.id));
  return { agents: ag.filter((a) => ['running', 'queued', 'resume', 'waiting'].includes(a.status)).length, questions: (S().questions ?? []).filter((q) => q.status === 'open' && ids.has(q.agent)).length };
}
const stopsWord = (n) => `${n} agent${n === 1 ? ' stops' : 's stop'}`;
function dropLong(stage, c) {
  const a = c.agents ? stopsWord(c.agents) : '';
  const q = c.questions ? `${c.questions} open question${c.questions === 1 ? ' is' : 's are'} withdrawn` : '';
  const what = a || q ? `${[a, q].filter(Boolean).join(' and ')}.` : 'Nothing is running for it.';
  return `${stage === 'queued' ? 'It is queued.' : `It is in ${stage}.`} ${what} It stays in the record as dropped. Nothing in git changes; files its tasks changed stay uncommitted.`;
}
const dropShort = (c) => (c.agents || c.questions ? `${[c.agents ? stopsWord(c.agents) : '', c.questions ? `${c.questions} question${c.questions === 1 ? '' : 's'} withdrawn` : ''].filter(Boolean).join(', ')}.` : 'Nothing is running for it.');
/** The reason box's rule: '' when it may go, else the text under the box. */
const whyRule = (why) => (!why.trim() ? 'Write why you drop it.' : why.trim().length > 500 ? 'At most 500 characters.' : '');
const newCid = () => (crypto.randomUUID?.() ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

// One dialog at a time, drawn outside #main (a redraw of the view never touches it): a centred 480 px dialog from
// 820 px, a sheet under it. It opens closed and gets its open class after a style read, so the first open animates.
function dlgOpen(html, kind, back, extra = {}) {
  dlgClose(false);
  const el = document.createElement('div');
  el.id = 'dlg';
  el.className = 'dlg-scrim';
  el.innerHTML = html; // built once; later changes go to its parts (the typed reason stays)
  document.body.append(el);
  ui.dlg = { kind, back, el, busy: false, cid: newCid(), ...extra };
  getComputedStyle(el).opacity; // the closed style first
  el.classList.add('open');
  return ui.dlg;
}
function dlgClose(focusBack = true) {
  const d = ui.dlg;
  if (!d) return;
  clearTimeout(d.slow);
  ui.dlg = null;
  d.el.remove();
  if (focusBack) (typeof d.back === 'function' ? d.back() : d.back)?.focus?.({ preventScroll: true });
}
/** The line under the box: an error in --bad, or a plain note (still sending). */
function dlgMsg(text, bad = true) {
  const m = ui.dlg?.el.querySelector('#dlgMsg');
  if (!m) return;
  if (m.textContent !== text) m.textContent = text;
  m.classList.toggle('bad', bad);
}
function openDrop(v) {
  const r = rel(v);
  if (!r || !canDrop(r) || ui.inflight) return; // one request at a time: a drop or major still waits for its answer
  if (ui.offline) return toast(NEEDS);
  const c = dropCounts(v);
  const title = r.kind === 'patch' ? `Patch of ${r.parent}` : r.title;
  const d = dlgOpen(`<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgD">
    <h2 id="dlgT">Drop ${esc(v)}<span class="dlg-long"> ${esc(title)}</span>?</h2>
    <p id="dlgD"><span class="dlg-long">${esc(dropLong(r.stage, c))}</span><span class="dlg-short">${esc(dropShort(c))}</span></p>
    <label class="dlgfield"><span>Why (kept in the record)</span><textarea id="dlgWhy" rows="3" placeholder="Why ..." name="search-dropwhy" ${NOFILL}></textarea></label>
    <div class="dlgrow"><p class="dlgmsg" id="dlgMsg" aria-live="polite"></p><span class="dlgcount" id="dlgCount">0 / 500</span></div>
    <div class="dlgbtns"><button type="button" class="btn" data-dlg="cancel">Cancel</button><button type="button" class="btn danger" data-dlg="drop" aria-disabled="true">Drop ${esc(v)}</button></div></div>`, 'drop', () => $('#dropBtn'), { v });
  d.el.querySelector('#dlgWhy').focus();
}
/** Counter, its colour and Drop's aria-disabled follow the box as typed. */
function dropTyped() {
  const d = ui.dlg;
  if (d?.kind !== 'drop') return;
  const why = d.el.querySelector('#dlgWhy').value;
  const n = why.trim().length;
  const cnt = d.el.querySelector('#dlgCount');
  const t = `${n} / 500`;
  if (cnt.textContent !== t) cnt.textContent = t;
  cnt.classList.toggle('bad', n > 500);
  if (!d.busy) d.el.querySelector('[data-dlg="drop"]').setAttribute('aria-disabled', String(!!whyRule(why)));
  const m = d.el.querySelector('#dlgMsg');
  if (n > 500) dlgMsg('At most 500 characters.');
  else if (m.classList.contains('bad') && ['At most 500 characters.', 'Write why you drop it.'].includes(m.textContent)) dlgMsg('', false);
}
async function dropSend() {
  const d = ui.dlg;
  if (d?.kind !== 'drop' || d.busy) return; // a second press while it sends sends nothing
  const box = d.el.querySelector('#dlgWhy');
  const btn = d.el.querySelector('[data-dlg="drop"]');
  const rule = whyRule(box.value);
  if (rule) { dlgMsg(rule); box.focus({ preventScroll: true }); return; }
  const why = box.value.trim();
  d.busy = true;
  ui.inflight = `drop:${d.v}`;
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Dropping...';
  dlgMsg('', false);
  d.slow = setTimeout(() => { if (ui.dlg === d) dlgMsg('Still dropping... orch is slow to answer.', false); }, 3000);
  try {
    const res = await cmdStrict('release.drop', { version: d.v, why }, { cid: d.cid });
    clearTimeout(d.slow);
    ui.inflight = null;
    if (ui.dlg === d) dlgClose(false);
    markDropped(d.v, res ?? {}, why);
    toast(`${res?.dropped ?? d.v} dropped`, 3000);
    ui.last.main = '';
    render();
    $('#dropBan')?.focus({ preventScroll: true });
  } catch (err) {
    clearTimeout(d.slow);
    ui.inflight = null;
    if (data?.markOff) toast(OWNER_MARK_OFF);
    if (ui.dlg !== d) return toast(err?.error ?? 'Failed'); // its dialog was closed by another view: say it here
    d.busy = false;
    d.cid = newCid(); // that request is answered; a new press is a new request
    btn.textContent = `Drop ${d.v}`;
    btn.setAttribute('aria-disabled', String(!!whyRule(box.value)));
    dlgMsg(err?.error ?? 'Failed');
  }
}
/** The page's own copy shows the drop at once (D8 within 2 s); the next payload brings the engine's own record. */
function markDropped(v, res, why) {
  const r = rel(v);
  if (r && r.stage !== 'dropped') { r.dropped = { at: res.at ?? new Date().toISOString(), why, stage: res.stage ?? r.stage }; r.stage = 'dropped'; }
  for (const id of res.stopped ?? []) { const a = agent(id); if (a) { a.status = 'stopped'; a.stop_reason = 'dropped'; a.inRoom = false; } }
}

// ── 1.7.0 QAQC modes (page-and-briefs.html P1-P6). Only a 1.7.0 lib/ sends qaqcModes: an old lib/ (W1) gets no chip,
// no Change, no TEST group, and Settings > QAQC drawn disabled. The page's own mode reader is lib/flow.mjs's rule:
// the release's qaqcMode, else Full (a release made before modes); aspects quick none, normal behaviour, full both. ──
const QMODES = ['quick', 'normal', 'full'];
const QNAME = { quick: 'Quick', normal: 'Normal', full: 'Full' };
const QASPECTS = { quick: [], normal: ['behaviour'], full: ['behaviour', 'security'] };
const RISKS = ['money', 'customer-data', 'logins', 'tokens', 'owner-check', 'file-routes'];
const QMODE_RESTART = 'Restart orch to use QAQC modes.';
const QMODE_MARK_OFF = 'Restart orch at normal priority to change a QAQC mode.';
const RETRY_MARK_OFF = 'Restart orch at normal priority to retry a stopped release.';
const QNEEDS_TEST = 'Needs a test command';
const QINTRO = 'How much checking a release gets. A release that touches money, customer data, logins, tokens, the owner check or file routes is always Full.';
const QDESC = { quick: 'one developer, the test command, no QAQC', normal: 'the team, one QAQC check: behaviour', full: 'the team, two QAQC checks: behaviour and security' };
const qaqcOn = () => !!data?.qaqcModes && !DEMO;
const modeOf = (r) => (QMODES.includes(r?.qaqcMode?.mode) ? r.qaqcMode.mode : 'full');
const aspectsOf = (mode) => QASPECTS[mode] ?? QASPECTS.full;
/** The project's default mode (absent = normal) and test command (absent = none), from its settings. */
const projQmode = (p = data?.project) => (QMODES.includes(p?.settings?.qaqcMode) ? p.settings.qaqcMode : 'normal');
const projTest = (p = data?.project) => String(p?.settings?.test ?? '').trim();
/** Risk words in the document's order (M6), "customer-data" read as "customer data". */
const riskWords = (rs) => RISKS.filter((w) => (Array.isArray(rs) ? rs : []).includes(w)).map((w) => w.replace(/-/g, ' '));
/** P2: who set the mode, as the chip's title says it. */
function qmodeWho(m) {
  if (m.by === 'product-owner') return 'set by the product owner';
  if (m.by === 'owner') return 'set by the owner';
  if (m.by === 'default') return 'project default';
  if (m.by === 'parent') return /^kept from /.test(m.why ?? '') ? m.why : 'kept from its release';
  return '';
}
/** P2: the chip's text, look (grey or accent) and title for a release. */
function qmodeChip(r) {
  const m = r?.qaqcMode;
  if (!m || !QMODES.includes(m.mode)) {
    if (r?.stage === 'queued' || r?.stage === 'planning') return { text: `QAQC: not set (default ${QNAME[projQmode()]})`, look: 'grey', tip: 'Not set yet: the project default applies when planning ends.' };
    return { text: 'QAQC: Full · before modes', look: 'grey', tip: 'Made before QAQC modes: Full.' };
  }
  const risks = riskWords(m.risks);
  const text = `QAQC: ${QNAME[m.mode]}${m.mode === 'full' && risks.length ? ` · touches ${risks.join(', ')}` : ''}`;
  const who = qmodeWho(m);
  const tip = [m.why ? `Why: ${m.why}` : '', who && who !== m.why ? who : ''].filter(Boolean).join(' · ');
  return { text, look: m.mode === 'quick' ? 'grey' : 'accent', tip };
}
const qmodeChipHtml = (r) => { const c = qmodeChip(r); return `<span class="qchip" data-look="${c.look}" title="${esc(c.tip)}" aria-label="${esc(`${c.text}. ${c.tip}`)}">${esc(c.text)}</span>`; };
/** P3: the owner may change a release's mode while it is queued or in planning, on a 1.7.0 lib/ only. */
const canChangeMode = (r) => qaqcOn() && !HOME && (r?.stage === 'queued' || r?.stage === 'planning');
/** What keeps a control from sending: offline first, then the agent mark (the engine refuses the owner then). */
const qBlock = (markText) => (ui.offline ? NEEDS : data?.markOff ? markText : '');
/** P3 locked cards: a risk locks Quick and Normal; no test command locks Quick. */
function qmodeLocks(risks, test) {
  const w = riskWords(risks);
  if (w.length) { const t = `Touches ${w[0]}: always Full`; return { quick: t, normal: t }; }
  return test ? {} : { quick: QNEEDS_TEST };
}
/** Three mode cards as one radio group: one Tab stop (the chosen card), arrow keys move, locked cards skipped. */
function qmodeCards(group, chosen, locks = {}, { all = false, plain = false } = {}) {
  return `<div class="qcards" role="radiogroup" aria-label="QAQC mode" data-qgroup="${group}">${QMODES.map((m) => {
    const lock = all ? 'off' : locks[m] ?? '';
    const on = m === chosen;
    return `<button type="button" role="radio" class="qcard" data-qcard="${m}" aria-checked="${on}" tabindex="${on ? 0 : -1}"${lock ? ' aria-disabled="true"' : ''}><b>${QNAME[m]}</b>${plain ? '' : `<span class="qdesc"> · ${esc(QDESC[m])}</span>`}${lock && lock !== 'off' ? `<small class="qlock">${esc(lock)}</small>` : ''}</button>`;
  }).join('')}</div>`;
}
/** Arrow keys and a click choose a card in place (a redraw is skipped while the page has focus in a form). */
function qcardPick(card) {
  if (!card || card.getAttribute('aria-disabled') === 'true') return false;
  const g = card.closest('[data-qgroup]');
  for (const c of g.querySelectorAll('[data-qcard]')) {
    const on = c === card;
    if (c.getAttribute('aria-checked') !== String(on)) c.setAttribute('aria-checked', String(on));
    if (c.getAttribute('tabindex') !== (on ? '0' : '-1')) c.setAttribute('tabindex', on ? '0' : '-1');
  }
  const mode = card.dataset.qcard;
  if (g.dataset.qgroup === 'set' && ui.qform) { ui.qform.mode = mode; qformSync(); }
  if (g.dataset.qgroup === 'dlg' && ui.dlg?.kind === 'qmode') { ui.dlg.mode = mode; qmodeTyped(); }
  return true;
}
function qcardKey(e) {
  const card = e.target.closest?.('[data-qcard]');
  if (!card || !['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(e.key)) return;
  e.preventDefault();
  const all = [...card.closest('[data-qgroup]').querySelectorAll('[data-qcard]')].filter((c) => c.getAttribute('aria-disabled') !== 'true');
  if (!all.length) return;
  const i = all.indexOf(card);
  const next = all[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
  if (qcardPick(next)) next.focus();
}

// P1 Settings > QAQC: its own part of project Settings, after Major. ui.qform keeps what is chosen and typed, so a
// redraw draws the same; it is dropped when saved or when the stored settings change under it.
function qformOf() {
  const p = data.project;
  const stored = { mode: projQmode(p), test: projTest(p) };
  const key = `${p?.id}:${stored.mode}:${stored.test}`;
  if (ui.qform?.key !== key) ui.qform = { key, stored, mode: stored.mode, test: p?.settings?.test ?? '', busy: false, err: '' };
  return ui.qform;
}
/** The keys that changed (the only ones sent, P1 Saving), {} when nothing did. */
function qformChanges(f) {
  const out = {};
  if (f.mode !== f.stored.mode && !data?.markOff) out.qaqcMode = f.mode;
  if (f.test.trim() !== f.stored.test) out.test = f.test.trim();
  return out;
}
function qaqcSection() {
  const on = qaqcOn();
  const f = qformOf();
  if (!on) return `<section class="qaqc" data-key="qaqc" aria-labelledby="qaqcH"><h4 class="h tight" id="qaqcH">QAQC</h4><p class="faint small qline" id="qaqcLine">${QMODE_RESTART}</p>${qmodeCards('set', f.stored.mode, {}, { all: true, plain: true })}<label class="fl"><span>Test command</span><input id="qf-test" class="mono" value="${esc(f.test)}" placeholder="npm test" disabled name="search-qf-test" ${NOFILL}></label><div class="row gap8"><button type="button" class="btn primary" data-qsave="1" disabled>Save</button></div></section>`;
  const off = !!ui.offline;
  const mk = !!data.markOff;
  const line = off ? NEEDS : mk ? QMODE_MARK_OFF : '';
  const locks = off || mk ? {} : qmodeLocks([], f.test.trim());
  const changed = Object.keys(qformChanges(f)).length > 0;
  const save = off || f.busy || !changed;
  return `<section class="qaqc" data-key="qaqc" aria-labelledby="qaqcH"><h4 class="h tight" id="qaqcH">QAQC</h4><p class="faint small qintro">${esc(QINTRO)}</p>${line ? `<p class="faint small qline" id="qaqcLine">${esc(line)}</p>` : ''}${qmodeCards('set', f.mode, locks, { all: off || mk })}<label class="fl"><span>Test command</span><input id="qf-test" class="mono" value="${esc(f.test)}" placeholder="npm test" spellcheck="false"${off ? ' disabled' : ''} name="search-qf-test" ${NOFILL}></label>${f.err ? `<p class="bad small qerr" id="qaqcErr" role="alert">${esc(f.err)}</p>` : ''}<div class="row gap8"><button type="button" class="btn primary" data-qsave="1"${save ? ' aria-disabled="true"' : ''}${off ? ` title="${NEEDS}"` : ''}>${f.busy ? 'Saving...' : 'Save'}</button></div></section>`;
}
/** After a card or the field changed: the Quick lock and Save follow at once, in place (the field keeps focus). */
function qformSync() {
  const f = ui.qform;
  const sec = document.querySelector?.('section.qaqc');
  if (!f || !sec || !qaqcOn() || ui.offline) return;
  const lock = data.markOff ? '' : qmodeLocks([], f.test.trim()).quick ?? '';
  const q = sec.querySelector('[data-qcard="quick"]');
  if (q && !data.markOff) {
    const was = q.getAttribute('aria-disabled') === 'true';
    if (was !== !!lock) { if (lock) q.setAttribute('aria-disabled', 'true'); else q.removeAttribute('aria-disabled'); }
    let s = q.querySelector('.qlock');
    if (lock && !s) { s = document.createElement('small'); s.className = 'qlock'; s.textContent = lock; q.append(s); } else if (!lock && s) s.remove();
  }
  const b = sec.querySelector('[data-qsave]');
  const off = f.busy || !Object.keys(qformChanges(f)).length;
  if (b && (b.getAttribute('aria-disabled') === 'true') !== off) { if (off) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }
}
/** The engine's refusal under the section, at once, word for word (P1 Refused: the choices stay as typed). */
function qformErr(text) {
  if (!ui.qform) return;
  ui.qform.err = text;
  const sec = document.querySelector?.('section.qaqc');
  let el = document.getElementById('qaqcErr');
  if (!el && sec && text) { el = document.createElement('p'); el.id = 'qaqcErr'; el.className = 'bad small qerr'; el.setAttribute('role', 'alert'); sec.querySelector('#qf-test')?.closest('label')?.after(el); }
  if (el) { if (text) el.textContent = text; else el.remove(); }
}
async function qaqcSave(btn) {
  const f = ui.qform;
  if (!f || f.busy || !qaqcOn()) return;
  if (ui.offline) return toast(NEEDS);
  const settings = qformChanges(f);
  if (!Object.keys(settings).length) return;
  f.busy = true;
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Saving...';
  qformErr('');
  try {
    await homeStrict('project.update', { id: data.project?.id ?? PROJ, settings });
    f.busy = false;
    // the page's own copy shows it now; the next payload brings the engine's (P1 Saved, within 2 s)
    if (data.project) data.project.settings = { ...(data.project.settings ?? {}), ...settings };
    ui.qform = null;
    toast('QAQC saved');
    ui.last.main = '';
    render();
  } catch (err) {
    f.busy = false;
    btn.textContent = 'Save';
    qformSync();
    qformErr(err?.error ?? 'Failed');
  }
}
/** The home project form: "QAQC mode" (select) and "Test command" beside Ship, the same rules and texts. */
function qaqcFields(p) {
  const on = !!data?.qaqcModes;
  const off = !!ui.offline;
  const mk = !!data?.markOff;
  const mode = projQmode(p);
  const test = p?.settings?.test ?? '';
  const line = !on ? QMODE_RESTART : off ? NEEDS : mk ? QMODE_MARK_OFF : '';
  const noTest = !String(test).trim();
  const opts = QMODES.map((m) => `<option value="${m}"${m === mode ? ' selected' : ''}${m === 'quick' && noTest && m !== mode ? ' disabled' : ''}>${m === 'quick' && noTest ? `Quick · ${QNEEDS_TEST}` : QNAME[m]}</option>`).join('');
  return `<label class="fl"><span>QAQC mode</span><select id="pf-q-mode"${!on || off || mk ? ' disabled' : ''} name="search-pq-mode" ${NOFILL}>${opts}</select>${line ? `<small class="faint">${esc(line)}</small>` : ''}</label><label class="fl"><span>Test command</span><input id="pf-q-test" class="mono" value="${esc(test)}" placeholder="npm test" spellcheck="false"${!on || off ? ' disabled' : ''} name="search-pq-test" ${NOFILL}><small class="faint">Quick runs it on every release; empty = none</small></label>`;
}
/** What the home form sends for the two fields: only what changed from the stored values (Normal and none for a new one). */
function qaqcFormSettings(p) {
  if (!data?.qaqcModes) return {};
  const out = {};
  const sel = document.getElementById('pf-q-mode');
  const tst = document.getElementById('pf-q-test');
  if (sel && !sel.disabled && sel.value !== projQmode(p)) out.qaqcMode = sel.value;
  if (tst && !tst.disabled && tst.value.trim() !== projTest(p)) out.test = tst.value.trim();
  return out;
}
/** The form's Quick option follows the test command as typed. */
function qaqcFormTyped(input) {
  const o = document.getElementById('pf-q-mode')?.querySelector?.('option[value="quick"]');
  if (!o) return;
  const none = !input.value.trim();
  const t = none ? `Quick · ${QNEEDS_TEST}` : 'Quick';
  if (o.textContent !== t) o.textContent = t;
  if (o.selected !== true && o.disabled !== none) o.disabled = none;
}

// P3 the Change dialog: in the 1.4.0 dialog frame (480 px, a sheet under 820 px), Cancel focused first.
const qwhyRule = (why) => (!why.trim() ? 'Write why.' : why.trim().length > 300 ? 'At most 300 characters.' : '');
function openQmode(v) {
  const r = rel(v);
  if (!r || !canChangeMode(r) || ui.inflight) return;
  const block = qBlock(QMODE_MARK_OFF);
  if (block) return toast(block);
  const locks = qmodeLocks(r.qaqcMode?.risks, projTest());
  let mode = r.qaqcMode?.mode ?? projQmode();
  if (locks[mode]) mode = 'full';
  const d = dlgOpen(`<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlgT">
    <h2 id="dlgT">QAQC mode for ${esc(v)}</h2>
    ${qmodeCards('dlg', mode, locks, { plain: true })}
    <label class="dlgfield"><span>Why</span><textarea id="dlgQwhy" rows="2" placeholder="Why this mode" name="search-qmodewhy" ${NOFILL}></textarea></label>
    <div class="dlgrow"><p class="dlgmsg" id="dlgMsg" aria-live="polite"></p><span class="dlgcount" id="dlgCount">0 / 300</span></div>
    <div class="dlgbtns"><button type="button" class="btn" data-dlg="cancel">Cancel</button><button type="button" class="btn primary" data-dlg="qsave" aria-disabled="true">Save</button></div></div>`, 'qmode', () => $('#qmodeBtn'), { v, mode });
  d.el.querySelector('[data-dlg="cancel"]').focus();
}
/** Counter and Save follow the box and the cards as typed. */
function qmodeTyped() {
  const d = ui.dlg;
  if (d?.kind !== 'qmode') return;
  const why = d.el.querySelector('#dlgQwhy').value;
  const n = why.trim().length;
  const cnt = d.el.querySelector('#dlgCount');
  const t = `${n} / 300`;
  if (cnt.textContent !== t) cnt.textContent = t;
  cnt.classList.toggle('bad', n > 300);
  if (!d.busy) d.el.querySelector('[data-dlg="qsave"]').setAttribute('aria-disabled', String(!!qwhyRule(why)));
  const m = d.el.querySelector('#dlgMsg');
  if (n > 300) dlgMsg('At most 300 characters.');
  else if (m.classList.contains('bad') && ['At most 300 characters.', 'Write why.'].includes(m.textContent)) dlgMsg('', false);
}
async function qmodeSend() {
  const d = ui.dlg;
  if (d?.kind !== 'qmode' || d.busy) return; // a second press while it sends sends nothing
  const box = d.el.querySelector('#dlgQwhy');
  const btn = d.el.querySelector('[data-dlg="qsave"]');
  const rule = qwhyRule(box.value);
  if (rule) { dlgMsg(rule); box.focus({ preventScroll: true }); return; }
  const why = box.value.trim();
  d.busy = true;
  ui.inflight = `qmode:${d.v}`;
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Saving...';
  dlgMsg('', false);
  try {
    await cmdStrict('release.mode', { version: d.v, mode: d.mode, why }, { cid: d.cid });
    ui.inflight = null;
    if (ui.dlg === d) dlgClose(false);
    const r = rel(d.v); // the chip within 2 s: the page's copy now, the engine's with the next payload
    if (r) r.qaqcMode = { mode: d.mode, why, risks: r.qaqcMode?.risks ?? [], by: 'owner', at: new Date().toISOString() };
    toast(`${d.v} QAQC: ${QNAME[d.mode]}`, 3000);
    ui.last.main = '';
    render();
    $('#qmodeBtn')?.focus({ preventScroll: true });
  } catch (err) {
    ui.inflight = null;
    if (data?.markOff) toast(QMODE_MARK_OFF);
    if (ui.dlg !== d) return toast(err?.error ?? 'Failed');
    d.busy = false;
    d.cid = newCid();
    btn.textContent = 'Save';
    btn.setAttribute('aria-disabled', String(!!qwhyRule(box.value)));
    dlgMsg(err?.error ?? 'Failed');
  }
}

// P4 the TEST group of a Quick release and its view; P5 the stopped banner.
/** The TEST chip: [state, text]. Stopped; passed (a try with exit 0, or past build); running (build, T1 done); failed n of 3k. */
function testState(r) {
  const tests = (Array.isArray(r?.tests) ? [...r.tests] : []).sort((a, b) => a.n - b.n);
  const last = tests.at(-1);
  if (r?.stopped) return ['stopped', 'stopped'];
  if ((last && last.exit === 0) || ['knowledge', 'achieved'].includes(r?.stage)) return ['passed', 'passed'];
  if (r?.stage === 'build' && (r.tasks ?? []).find((t) => t.id === 'T1')?.status === 'done') return ['running', 'running'];
  if (last) { const n = tests.filter((t) => t.exit !== 0).length; return ['failed', `failed ${n} of ${Math.max(3, Math.ceil(tests.length / 3) * 3)}`]; }
  return ['notyet', 'not yet'];
}
const testChip = (r) => { const [s, t] = testState(r); return `<span class="chip tchip" data-t="${s}">${esc(t)}</span>`; };
/** "40 s", "2 min 10 s": a test try's time. */
const testDur = (ms) => { const s = Math.max(0, Math.round((Number(ms) || 0) / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`; };
const testLine = (t) => `Try ${t.n} · exit ${t.exit} · ${testDur(t.ms)} · ${hhmm(t.at)}`;
const testLogUrl = (r, t) => (typeof t.log === 'string' && t.log.startsWith('/') ? t.log : `${BASE}/api/test-log/${encodeURIComponent(r.id)}/${encodeURIComponent(t.n)}`);
function testGroup(r, d) {
  const k = `test:${r.id}`;
  const row = node({ to: href('r', r.id, 'test'), depth: d + 1, label: 'Test command', right: testChip(r), on: sel('r', r.id, 'test'), cls: 'leaf' });
  return group({ key: k, open: isOpen(k, r.stage === 'build'), depth: d, label: `${ic('qaqc')}<span class="lbl">TEST</span>`, to: href('r', r.id, 'test'), on: sel('r', r.id, 'test'), body: row });
}
function stoppedBanner(r) {
  if (!qaqcOn() || !r?.stopped || r.stage === 'dropped') return '';
  const at = hhmm(r.stopped.at);
  const noCmd = /no test command/i.test(r.stopped.why ?? '');
  const n = Number(String(r.stopped.why ?? '').match(/failed (\d+) times/)?.[1]) || 3;
  const head = noCmd ? `Stopped at ${at}: ${data.project?.name ?? PROJ} has no test command.` : `Stopped at ${at}: the test command failed ${n} times.`;
  const sub = noCmd ? '<a class="qset" href="#/settings">Set one in Settings &gt; QAQC.</a>' : 'Look at the last log, fix it or let a developer try again.';
  const block = qBlock(RETRY_MARK_OFF);
  const dis = block ? ` aria-disabled="true" title="${esc(block)}"` : '';
  const busy = ui.inflight === `retry:${r.id}`;
  return `<div class="stopban" id="stopBan" role="note" data-key="stop:${esc(r.id)}"><p><b>${esc(head)}</b></p><p class="faint">${sub}</p><div class="row gap8 wrap"><button type="button" class="btn primary" data-qretry="${esc(r.id)}"${dis || (busy ? ' aria-disabled="true"' : '')}>${busy ? 'Trying...' : 'Try again'}</button>${data.releaseDrop ? `<button type="button" class="btn dropbtn" data-drop="${esc(r.id)}"${dis}>Drop release</button>` : ''}${block ? `<span class="needs">${esc(block)}</span>` : ''}</div></div>`;
}
async function retrySend(btn) {
  const v = btn.dataset.qretry;
  const r = rel(v);
  if (!r?.stopped || ui.inflight) return;
  const block = qBlock(RETRY_MARK_OFF);
  if (block) return toast(block);
  ui.inflight = `retry:${v}`;
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Trying...';
  try {
    await cmdStrict('release.retry', { version: v });
    ui.inflight = null;
    r.stopped = null; // the banner goes now; the next payload brings the engine's record
    toast(`${v} goes on`, 3000);
  } catch (err) {
    ui.inflight = null;
    if (data?.markOff) toast(RETRY_MARK_OFF);
    else toast(err?.error ?? 'Failed');
  }
  ui.last.main = '';
  render();
}
function testView(r) {
  crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['Test command']);
  if (!qaqcOn() || modeOf(r) !== 'quick') return empty(`${esc(r.id)} has no test command run.`);
  const tests = [...(Array.isArray(r.tests) ? r.tests : [])].sort((a, b) => a.n - b.n);
  const cmd = projTest();
  const lines = tests.map((t) => `<li class="tline" data-key="try:${esc(t.n)}"><span>${esc(testLine(t))}</span>${fileChips([{ name: `run-${t.n}.log`, url: testLogUrl(r, t), kind: 'text' }], `test-${r.id}-${t.n}`)}</li>`).join('');
  return `<div class="page testview">${stoppedBanner(r)}<div class="rhead"><div><h1 class="tight">Test command</h1><span class="muted">${esc(r.id)} · ${testChip(r)}</span></div></div>
    <p class="mono tcmd">${cmd ? esc(cmd) : '<span class="faint">No test command set.</span>'}</p>
    ${tests.length ? `<ol class="tlines">${lines}</ol>` : `<p class="faint">The test command runs when T1 is done.</p>`}</div>`;
}
// The cards, the Settings field, Save, Change and Try again: on window, so the first document listeners stay the ones
// older page tests read (composer-send mousedown, page-drop click and keydown).
window.addEventListener('keydown', (e) => qcardKey(e));
window.addEventListener('input', (e) => {
  if (e.target.id === 'dlgQwhy') return qmodeTyped();
  if (e.target.id === 'qf-test' && ui.qform) { ui.qform.test = e.target.value; return qformSync(); }
  if (e.target.id === 'pf-q-test') return qaqcFormTyped(e.target);
});
window.addEventListener('click', (e) => {
  const t = e.target.closest?.('[data-qcard],[data-qsave],[data-qmode],[data-qretry]');
  if (!t) return;
  if (t.dataset.qcard) return qcardPick(t);
  if (t.getAttribute('aria-disabled') === 'true') { if (t.title) toast(t.title); return; }
  if (t.dataset.qsave) return qaqcSave(t);
  if (t.dataset.qmode) return openQmode(t.dataset.qmode);
  if (t.dataset.qretry) return retrySend(t);
});

// ── 1.4.0 M4: Settings > Major. On a 1.4.0 lib/ (releaseDrop) and a project with a release: read-only while a release
// is open, else editable for a higher major with a confirm. An old lib/ or the home form: fixed once a release exists. ──
/** The release that keeps the major fixed: the one in flight, else the newest queued (M2 refusal 4). */
const majorHolder = () => S().releases.find((r) => IN_FLIGHT.includes(r.stage)) ?? [...S().releases].reverse().find((r) => r.stage === 'queued') ?? null;
const majorFixedText = (r) => `Fixed while ${r.id} is open (${r.stage}). Drop it or let it finish to start a new major.`;
const majorHigherText = (m, n) => `Higher than ${m} starts a new major: the next release is ${n}.0.0.`;
const majorNotHigher = (n, m) => `Major ${n} is not higher than this project's major ${m}: a new major must be higher.`;
const MAJOR_RE = /^(0|[1-9]\d{0,2})$/; // a whole number 0 to 999, no leading zero (M2 refusal 2)
/** The typed value of the field as the N of the line: itself when it is a higher whole number, else the next one up. */
const majorTyped = (raw, m) => (MAJOR_RE.test(String(raw).trim()) && Number(raw) > m ? Number(raw) : m + 1);
function majorField(st, tip) {
  const m = projMajor() ?? 1;
  const r = majorHolder();
  const off = !!ui.offline;
  const err = ui.pform?.majorErr;
  const line = off ? NEEDS : r ? majorFixedText(r) : majorHigherText(m, majorTyped(ui.pform?.majorRaw ?? m, m));
  const val = ui.pform?.majorRaw ?? String(st.major ?? m);
  return `<label class="fl"><span>Major version</span><input id="pf-s-major" type="number" min="0" max="999" step="1" value="${esc(r ? String(m) : val)}" title="${esc(tip)}"${r ? ' readonly aria-readonly="true"' : ''}${off ? ' disabled' : ''} aria-describedby="pf-major-line" name="search-ps-major" ${NOFILL}><small class="faint" id="pf-major-line">${esc(line)}</small>${err ? `<small class="bad" id="pf-major-err" role="alert">${esc(err)}</small>` : ''}</label>`;
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'dlgWhy') return dropTyped();
  if (e.target.id !== 'pf-s-major' || !ui.pform || !data?.releaseDrop) return;
  ui.pform.majorRaw = e.target.value;
  const m = projMajor() ?? 1;
  const l = document.getElementById('pf-major-line');
  const t = majorHigherText(m, majorTyped(e.target.value, m));
  if (l && !majorHolder() && !ui.offline && l.textContent !== t) l.textContent = t; // updated as typed, focus stays
});
/** A home command whose refusal the caller shows (Settings > Major): resolves the result, rejects { error }. */
async function homeStrict(name, args) {
  if (DEMO) throw { error: 'This is the demo: nothing changes here.' };
  if (ui.offline) throw { error: NEEDS };
  let r;
  try { r = await fetch('/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); } catch { throw { error: NEEDS }; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw { error: refusalText(body) };
  return body.result;
}
/** The error under the field, shown at once (a redraw is skipped while the field has focus, 1.0.2 F40). */
function majorErr(text) {
  if (!ui.pform) return;
  ui.pform.majorErr = text;
  const l = document.getElementById('pf-major-line');
  let el = document.getElementById('pf-major-err');
  if (!el && l && text) { el = document.createElement('small'); el.id = 'pf-major-err'; el.className = 'bad'; el.setAttribute('role', 'alert'); l.after(el); }
  if (el) { if (text) el.textContent = text; else el.remove(); }
}
function openMajor(n, args) {
  if (ui.inflight) return;
  const name = data.project?.name ?? PROJ;
  const d = dlgOpen(`<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgD">
    <h2 id="dlgT">${esc(`Start major ${n} for ${name}?`)}</h2>
    <p id="dlgD">${esc(`The next release is ${n}.0.0. A major cannot go back down.`)}</p>
    <p class="dlgmsg" id="dlgMsg" aria-live="polite"></p>
    <div class="dlgbtns"><button type="button" class="btn" data-dlg="cancel">Cancel</button><button type="button" class="btn primary" data-dlg="major">Start major ${n}</button></div></div>`, 'major', () => $('#pf-s-major'), { n, args, name });
  d.el.querySelector('[data-dlg="major"]').focus();
}
async function majorSend() {
  const d = ui.dlg;
  if (d?.kind !== 'major' || d.busy) return;
  const btn = d.el.querySelector('[data-dlg="major"]');
  d.busy = true;
  ui.inflight = 'major';
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Starting...';
  try {
    const res = await homeStrict('project.update', d.args);
    ui.inflight = null;
    if (ui.dlg === d) dlgClose(false);
    // the page's copies of the major change now (the Lead room text and "N more planned" within 2 s, M4)
    if (data.project) data.project.settings = { ...(data.project.settings ?? {}), major: d.n };
    if (data.state) data.state.major = d.n;
    ui.pform = null;
    toast(`${d.name} is on major ${d.n}. Next release ${res?.next ?? `${d.n}.0.0`}.`, 3000);
    ui.last.main = '';
    render();
    $('#pf-s-major')?.focus({ preventScroll: true }); // the dialog had the focus: back to the field, not the page top
  } catch (err) {
    ui.inflight = null;
    if (data?.markOff) toast(OWNER_MARK_OFF);
    if (ui.dlg === d) dlgClose(true);
    else if (!document.getElementById('pf-major-line')) toast(err?.error ?? 'Failed'); // the form is gone: say it here
    majorErr(err?.error ?? 'Failed');
  }
}
document.addEventListener('click', (e) => {
  const d = ui.dlg;
  // a click outside the dialog: pressed and let go on the dark background (a text selection dragged out of the box
  // ends its click on the background too, and must not close it); while it sends, the dialog stays for its answer
  if (d && e.target === d.el) { if (d.downOut && !d.busy) dlgClose(); return; }
  const t = e.target.closest?.('[data-dlg],[data-drop]');
  if (!t) return;
  if (t.dataset.drop) { if (t.getAttribute('aria-disabled') === 'true') return; return openDrop(t.dataset.drop); }
  const k = t.dataset.dlg;
  if (k === 'cancel') { if (!ui.dlg?.busy) dlgClose(); return; }
  if (k === 'drop') return dropSend();
  if (k === 'major') return majorSend();
  if (k === 'qsave') return qmodeSend();
  if (typeof ui.dlg?.onAct === 'function') return ui.dlg.onAct(k); // a dialog another file opened (web/settings.js)
});
// Another view (a link, Back) closes the dialog: it belongs to the view that opened it. A request already sent keeps
// going (ui.inflight holds a second one back) and its answer shows as a toast.
window.addEventListener('hashchange', () => dlgClose(false));
// Where a press starts tells a click outside from a selection dragged out of the box; an aria-disabled Drop keeps the
// focus in the reason box when pressed (D7: "a press keeps focus").
window.addEventListener('mousedown', (e) => { if (!ui.dlg) return; ui.dlg.downOut = e.target === ui.dlg.el; if (e.target.closest?.('[data-dlg="drop"][aria-disabled="true"]')) e.preventDefault(); }); // on window: the composer's guard stays the first document one
// Escape closes; Tab stays inside the dialog. Enter in the reason box is a new line (no key sends).
document.addEventListener('keydown', (e) => {
  const d = ui.dlg;
  if (!d) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (!d.busy) dlgClose(); return; }
  if (e.key !== 'Tab') return;
  const f = [...d.el.querySelectorAll('textarea, button')].filter((x) => x.getAttribute('tabindex') !== '-1'); // one Tab stop per card group
  const i = f.indexOf(document.activeElement);
  if (i === -1 || (e.shiftKey && i === 0) || (!e.shiftKey && i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
}, true);

// ── the release thread: a group chat room ─────────────────────────────────
const PCOL = { lead: '--p-lead', 'product-owner': '--p-po', 'task-manager': '--p-tm', developer: '--p-dev', qaqc: '--p-qa' };
const who = (id) => agent(id)?.role;
// Who settled a remark: the owner (stored as owner, or the old kind in a copy an older page saved) is "You" with no
// agent link; an agent keeps its picture and the link to its session.
function settledBy(m) {
  if (!m.resolved_by) return { pic: '', name: '' };
  if (isMe(m.resolved_by)) return { pic: avatar('owner', true), name: '<b>You</b> ' };
  const role = who(m.resolved_by);
  return { pic: role ? avatar(role, true) : '', name: `<a class="mono" href="${href('a', m.resolved_by)}">${esc(m.resolved_by)}</a> ` };
}
/** One message as a bubble. `first` = it starts a run of the same sender: avatar and name only there. */
// 1.2.4 K5: a thread message's video and files are chips too (the rail already counted its files).
function msgView(m, r, first = true) {
  const by = m.by ?? 'lead';
  const kind = m.kind ?? 'note';
  const refs = (m.refs ?? []).map((f) => (/\.(html|md)$/.test(f) && f.startsWith('knowledge/') ? `<a class="ref" href="${docRoute(f)}">${ic('file')}${esc(f)}</a>` : `<span class="ref">${ic('file')}${esc(f)}</span>`)).join('');
  const settled = settledBy(m);
  const tags = `${kind !== 'note' && kind !== 'lead' ? `<span class="kind" data-k="${esc(kind)}">${esc(KIND[kind] ?? kind)}</span>` : ''}${m.to ? `<span class="to">to ${esc(pname(m.to))}</span>` : ''}${m.task ? `<a class="tid" href="${href('r', r.id, 't', m.task)}">${esc(m.task)}</a>` : ''}`;
  return `<div class="rmsg${first ? ' first' : ''}" id="m-${esc(m.id)}" style="--c:var(${PCOL[by] ?? '--text3'})" data-status="${esc(m.status ?? '')}">
    <div class="rav">${first ? avatar(by) : ''}</div>
    <div class="rb">${first ? `<div class="rname">${esc(pname(by))}${m.agent ? `<a class="mono" href="${href('a', m.agent)}" title="Open the session of ${esc(m.agent)}">${esc(m.agent)}</a>` : ''}</div>` : ''}
      <div class="rbub">${tags ? `<div class="rtags">${tags}</div>` : ''}
        ${clamp(m.id, `<div class="mt" data-say="t-${esc(r.id)}-${esc(m.id)}">${mdx(m.text, r)}</div>`, m.text.length > 520 || m.text.split('\n').length > 8)}
        ${refs ? `<div class="refs">${refs}</div>` : ''}${fileChips(msgFiles(m), m.id)}
        <div class="rmeta">${sayBtn(`t-${esc(r.id)}-${esc(m.id)}`)}<span class="mono">${esc(m.id)}</span><span title="${esc(m.at)}">${clock(m.at)}</span></div></div>
      ${m.resolution ? `<div class="rrep">${settled.pic}<div>${settled.name}${rich(m.resolution, r)}</div></div>`
    : m.status === 'open' ? `<div class="ropen">${warn('Open')}waits for ${esc(pname(m.to))}</div>` : ''}
    </div></div>`;
}

/** The lead hands every settled remark to the product owner as a lesson. They repeat what is above, so a run of them is one line. */
function lessonsView(ms, r) {
  const key = `les:${ms[0].id}`;
  const open = ui.expanded.has(key);
  const left = ms.filter((m) => m.status === 'open').length;
  return `<div class="fold"><button class="sys" data-expand="${key}">${avatar('lead', true)}<span>Lead passed ${ms.length} lesson${ms.length > 1 ? 's' : ''} to the product owner${left ? `, <b class="hot">${left} open</b>` : ', settled'}</span><span class="idl">${open ? 'Hide' : 'Show'}</span></button>
    ${open ? ms.map((m, i) => msgView(m, r, i === 0)).join('') : ''}</div>`;
}
/** A session that ended, where it ended: who, on what, how long, what came out. A click opens its log. */
const sessionCard = (a) => `<a class="scard" data-s="${a.status}" href="${href('a', a.id)}">${avatar(a.role, true)}<div class="grow"><div class="sl1"><b>${esc(pname(a.role))}</b> <span class="mono faint">${esc(a.id)}</span> <span>${a.status === 'failed' ? 'failed' : 'finished'} ${esc(jobText(a))}</span></div>${a.summary ? `<div class="sl2">${esc(a.summary)}</div>` : ''}</div><div class="sl3"><span>${spent(a)}</span><span>${money(a)}</span></div></a>`;
const joinedLine = (l) => `<div class="sys join">${l.map((a) => `<a href="${href('a', a.id)}">${avatar(a.role, true)}<b class="mono">${esc(a.id)}</b> joined: ${esc(jobText(a))}</a>`).join('')}</div>`;

function threadView(r) {
  const f = ui.threadFilter;
  const ag = agentsOf(r);
  const pick = { all: () => true, open: (m) => m.status === 'open', remarks: (m) => ['remark', 'decision', 'lesson'].includes(m.kind), qaqc: (m) => m.kind === 'qaqc', sessions: () => false };
  const items = r.thread.filter(pick[f] ?? pick.all).map((m) => ({ at: m.at, m }));
  if (f === 'all' || f === 'sessions') {
    for (const a of ag) {
      if (!['remarks', 'lessons'].includes(a.job)) items.push({ at: a.started_at, join: a });
      if (!isActive(a) && a.ended_at) items.push({ at: a.ended_at, end: a });
    }
  }
  items.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  // C6: a message that arrives while the thread is open moves in like one in a room (rows(), arrivals()).
  const fresh = arrivals(`thread:${r.id}:${f}`, items.filter((x) => x.m).map((x) => `t-${x.m.id}`));
  let out = '';
  let lastDay = '';
  let prev = null;
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    const d = day(x.at);
    if (d !== lastDay) { out += `<div class="day">${esc(d)}</div>`; lastDay = d; prev = null; }
    if (x.join) {
      const l = [x.join];
      while (items[i + 1]?.join) l.push(items[++i].join);
      out += joinedLine(l); prev = null;
    } else if (x.end) { out += sessionCard(x.end); prev = null; }
    else if (x.m.kind === 'lesson' && x.m.by === 'lead' && f !== 'open') {
      const l = [x.m];
      while (items[i + 1]?.m?.kind === 'lesson') l.push(items[++i].m);
      out += lessonsView(l, r); prev = null;
    } else {
      const m = x.m;
      const first = !prev || prev.by !== m.by || prev.agent !== m.agent || Date.parse(m.at) - Date.parse(prev.at) > 600_000;
      out += rows([[`t-${m.id}`, msgView(m, r, first), true]], fresh);
      prev = m;
    }
  }
  const past = ag.filter((a) => !isActive(a)).length;
  const tabs = [['all', 'All', r.thread.length], ['open', 'Open', openRemarks(r).length], ['remarks', 'Remarks', r.thread.filter(pick.remarks).length], ['qaqc', 'QAQC', r.thread.filter(pick.qaqc).length], ['sessions', 'Sessions', past]];
  crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['Thread']);
  ui.immersive = true;
  const members = [...new Set(['lead', ...PERSONAS.filter((p) => ag.some((a) => a.role === p))])];
  return tlay(`<div class="chatwrap room">
    <div class="roomlog"><div class="chatlog" id="chatlog"><div class="chatcol roomhead"><div class="stackav">${members.map((p) => avatar(p, true)).join('')}</div><div class="grow rtitle"><b>${esc(r.id)} ${esc(r.kind === 'patch' ? `Patch of ${r.parent}` : r.title)}</b><span class="faint">${members.length} personas · ${ag.length} sessions</span></div>
      <div class="seg small">${tabs.map(([k, t, n]) => `<button data-filter="${k}" class="${f === k ? 'on' : ''}">${t} <span class="n">${n}</span></button>`).join('')}</div></div><div class="chatcol">${out || '<div class="empty small">Nothing here.</div>'}</div></div>${JUMP}</div>
    ${dock(r)}</div>`);
}
/** Under the chat, where a group chat says who is typing: the agents on this release right now, the waiting ones first. */
// F160: on a paused project its queued and resume agents are one grey line, never rows; "Pausing · N finishing" comes
// first while agents with a live process end their run (F1).
function dock(r) {
  if (r.stage === 'dropped') return `<div class="dock idle"><div class="chatcol faint"><div class="dkline">${esc(`${r.id} was dropped${r.dropped?.at ? ` at ${hhmm(r.dropped.at)}` : ''}. No agent works on it.`)}</div></div></div>`; // D8
  const l = agentsOf(r).filter(working).sort((a, b) => (b.status === 'waiting') - (a.status === 'waiting') || a.started_at.localeCompare(b.started_at));
  const fin = finishing(), held = agentsOf(r).filter(pausedWait).length;
  const lines = [fin ? `Pausing · ${fin} finishing` : '', held ? pausedLine(held) : ''].filter(Boolean).map((t) => `<div class="dkline">${esc(t)}</div>`).join('');
  if (!l.length) return `<div class="dock idle"><div class="chatcol faint">${lines || 'No agent is on this release right now.'}</div></div>`;
  return `<div class="dock">${lines ? `<div class="chatcol dklines faint">${lines}</div>` : ''}<div class="chatcol docklist">${l.map((a) => {
    const wait = a.status !== 'running';
    const last = logOf(a).filter((x) => x.kind !== 'run').at(-1);
    return `<a class="dk${wait ? ' wait' : ''}${ui.drawer?.id === a.id ? ' on' : ''}" href="${href('a', a.id)}" title="${esc(`${pname(a.role)} ${a.id}: ${jobText(a)}`)}"><span class="dkav">${avatar(a.role)}${wait ? warn(waitsOn(a)) : '<i class="typing"><i></i><i></i><i></i></i>'}</span><span class="dkt"><b><span class="mono">${esc(a.id)}</span> ${esc(jobText(a))}</b><span>${wait ? esc(waitsOn(a)) : todoNow(a) ? `${todoNow(a).d}/${todoNow(a).n} · ${esc(todoNow(a).cur)}` : last ? esc(shortLine(last)) : 'starting'}</span></span></a>`;
  }).join('')}</div></div>`;
}
const JUMP = '<button class="jump" id="jump" hidden>Newest<svg viewBox="0 0 12 12"><path d="M6 2v7.5M2.8 6.6 6 9.8l3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
const shortLine = (l) => (l.kind === 'tool' ? tidy(l.text) : l.text).replace(/\s+/g, ' ').slice(0, 160);
const tidy = (t) => t.replace(/^mcp__(?:\w+?_)?([A-Za-z]+)__/, '$1 ').replace(/^(\w+) cd \S+ ?(?:&&|;)\s*/, '$1 ');
function syncJump() {
  const l = $('#chatlog');
  const j = $('#jump');
  if (l && j) j.hidden = l.scrollHeight - l.scrollTop - l.clientHeight < 160;
}
document.addEventListener('scroll', (e) => { if (e.target.id === 'chatlog') syncJump(); }, true);

function dag(r, compact = false) {
  const tasks = r.tasks;
  const depth = new Map();
  const d = (t) => {
    if (!t) return 0;
    if (depth.has(t.id)) return depth.get(t.id);
    depth.set(t.id, 0);
    const v = t.deps.length ? 1 + Math.max(...t.deps.map((x) => d(tasks.find((y) => y.id === x)))) : 0;
    depth.set(t.id, v);
    return v;
  };
  tasks.forEach(d);
  const W = compact ? 200 : 232, GX = compact ? 44 : 60, H = compact ? 84 : 102, GY = 12;
  const cols = [];
  for (const t of tasks) (cols[depth.get(t.id)] ??= []).push(t);
  const pos = new Map();
  cols.forEach((col, x) => col.forEach((t, y) => pos.set(t.id, { x: x * (W + GX), y: y * (H + GY) })));
  const width = cols.length * (W + GX) - GX;
  const height = Math.max(...cols.map((c) => c.length)) * (H + GY) - GY;
  const edges = tasks.flatMap((t) => t.deps.filter((dep) => pos.has(dep)).map((dep) => {
    const a = pos.get(dep), b = pos.get(t.id);
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2;
    const ok = tasks.find((z) => z.id === dep)?.status === 'done';
    return `<path d="M${x1} ${y1} C ${x1 + GX / 2} ${y1}, ${x2 - GX / 2} ${y2}, ${x2} ${y2}" class="edge${ok ? ' ok' : ''}"/>`;
  })).join('');
  const cards = tasks.map((t) => {
    const p = pos.get(t.id);
    return `<a class="tcard" data-s="${t.status}" href="${href('r', r.id, 't', t.id)}" style="left:${p.x}px;top:${p.y}px;width:${W}px;height:${H}px">
      <div class="th"><span class="tid">${esc(t.id)}</span>${taskChip(t)}</div>
      <div class="tt">${esc(t.title)}</div>
      ${compact ? '' : `<div class="ta">${t.agent ? `<span class="mono">${esc(t.agent)}</span>` : ''}${t.attempts > 1 ? `<span>try ${t.attempts}</span>` : ''}<span class="mono path">${esc(t.paths.join(' '))}</span></div>`}
    </a>`;
  }).join('');
  return `<div class="dag"><div style="position:relative;width:${width}px;height:${height}px"><svg width="${width}" height="${height}">${edges}</svg>${cards}</div></div>
    ${compact ? '' : '<div class="legend faint">Arrows: what must finish first. Tasks in one column run at the same time, one developer each.</div>'}`;
}

function tasksView(r) {
  const by = (s) => r.tasks.filter((t) => t.status === s).length;
  return `<div class="page">${crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['DEV'])}
    <h2 class="tight">DEV <span class="faint">${esc(r.id)}</span></h2>
    <p class="muted">Split by the task manager into the biggest blocks that can run in parallel. ${['done', 'doing', 'todo', 'rejected', 'failed'].filter(by).map((s) => `${by(s)} ${s}`).join(' · ')}</p>
    ${r.tasks.length ? dag(r) : '<div class="empty small">The task manager has not split this release yet.</div>'}
    <div class="tlist">${r.tasks.map((t) => `<a class="trow" href="${href('r', r.id, 't', t.id)}"><span class="tid">${esc(t.id)}</span><span class="grow">${esc(t.title)}</span>${t.deps.length ? `<span class="faint">after ${esc(t.deps.join(', '))}</span>` : ''}${t.agent ? `<span class="mono faint">${esc(t.agent)}</span>` : ''}${taskChip(t)}</a>`).join('')}</div></div>`;
}

function taskView(r, t) {
  if (!t) return empty('No such task.');
  const a = t.agent && S().agents.find((x) => x.id === t.agent);
  const msgs = r.thread.filter((m) => m.task === t.id);
  const after = r.tasks.filter((x) => x.deps.includes(t.id));
  ui.immersive = true; // A2: the page scrolls inside the thread layout, beside its rail
  return tlay(`<div class="page tpage">${crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['DEV', href('r', r.id, 'tasks')], [esc(t.id)])}
    <div class="rhead"><div><h1><span class="v">${esc(t.id)}</span> ${esc(t.title)}</h1><div class="row wrap gap8">${taskChip(t)}${t.attempts ? `<span class="faint">attempt ${t.attempts}</span>` : ''}${t.done_at ? `<span class="faint">done ${ago(t.done_at)}</span>` : ''}</div></div></div>
    <div class="cols">
      <div>
        ${a ? `<div class="agents one">${agentCard(a)}</div>` : ''}${a?.todo?.length ? `<section class="card"><h3 class="h">${esc(a.id)}'s task list <span class="faint">${todoNow(a).d} of ${todoNow(a).n}</span></h3>${todoList(a.todo)}</section>` : ''}<section class="card longtext"><h3 class="h">What to build</h3>${clamp(`td:${r.id}:${t.id}`, mdx(t.desc, r), t.desc.length > 900)}<h3 class="h">Done when</h3>${clamp(`ta:${r.id}:${t.id}`, mdx(t.accept, r), t.accept.length > 900)}${t.remark ? `<h3 class="h">Developer note</h3>${clamp(`tr:${r.id}:${t.id}`, mdx(t.remark, r), t.remark.length > 900)}` : ''}</section>
        ${msgs.length ? `<section><h3 class="h">In the thread</h3><div class="chatcol roomcol">${msgs.map((m) => msgView(m, r)).join('')}</div></section>` : ''}
      </div>
      <aside class="facts card">
        <dl><dt>Release</dt><dd><a href="${href('r', r.id)}">${esc(r.id)}</a></dd>
        <dt>After</dt><dd>${t.deps.length ? t.deps.map((x) => `<a class="tid" href="${href('r', r.id, 't', x)}">${esc(x)}</a>`).join(' ') : '<span class="faint">nothing, starts at once</span>'}</dd>
        <dt>Unblocks</dt><dd>${after.length ? after.map((x) => `<a class="tid" href="${href('r', r.id, 't', x.id)}">${esc(x.id)}</a>`).join(' ') : '<span class="faint">-</span>'}</dd>
        <dt>Paths</dt><dd>${t.paths.map((p) => `<code>${esc(p)}</code>`).join(' ')}</dd>
        <dt>Developer</dt><dd>${a ? `<a class="mono" href="${href('a', a.id)}">${esc(a.id)}</a> ${statusChip(agStatus(a), waitsOn(a))}` : '<span class="faint">none yet</span>'}</dd></dl>
      </aside>
    </div></div>`, ' tlpage');
}

function failureList(list) {
  return `<div class="fails">${list.map((f) => `<div class="fail" data-sev="${esc(f.sev)}"><span class="sev">${esc(f.sev)}</span><span class="mono faint">${esc(f.id ?? '')}</span><div><b>${esc(f.title)}</b>${f.detail ? `<div class="muted">${esc(f.detail)}</div>` : ''}
    ${f.where || f.proof ? `<dl class="proof">${f.where ? `<dt>Where</dt><dd class="mono">${esc(f.where)}</dd>` : ''}${f.proof ? `<dt>Proof</dt><dd>${esc(f.proof)}</dd>` : ''}${f.expected ? `<dt>Expected</dt><dd>${esc(f.expected)}</dd>` : ''}${f.actual ? `<dt>Actual</dt><dd>${esc(f.actual)}</dd>` : ''}${f.shot ? `<dt>Screenshot</dt><dd><a class="mono" href="${docUrl(f.shot)}" target="_blank" rel="noopener">${esc(f.shot)}</a></dd>` : ''}</dl>` : ''}</div></div>`).join('')}</div>`;
}

// An aspect card counts only real failures (1.5.0 G10); the findings that went to jo later are not failures.
function aspectGrid(r) {
  return `<div class="aspects">${(r.qaqcPlan ?? []).map((a) => {
    const run = r.qaqc.find((q) => q.aspect === a.id);
    const v = run ? (run.status === 'done' ? run.verdict : 'running') : null;
    return `<a class="aspect" data-v="${esc(v ?? 'planned')}" href="${href('r', r.id, 'q', a.id)}"><div class="row between"><b>${esc(a.title)}</b>${run?.status === 'done' ? verdictChip(run.verdict) : run ? statusChip('doing') : verdictChip(null)}</div><span class="muted">${esc(run?.summary ?? a.why)}</span>${realCount(run) ? `<span class="faint">${realCount(run)} failure${realCount(run) > 1 ? 's' : ''}</span>` : ''}</a>`;
  }).join('')}</div>`;
}
// The page's one copy of lib/flow.mjs isReal (it cannot import lib/): the engine stores real on every failure since
// 1.5.0; an old engine's payload has none, so each of its failures counts, as before (grading.html G10).
const realFail = (f) => f?.real !== false;
const realCount = (run) => (run?.failures ?? []).filter(realFail).length;

// Each agent keeps its own task list (jo todo: the owner sees where it is, like Claude Code's todo list.
function todoNow(a) {
  const l = a?.todo ?? [];
  if (!l.length) return null;
  const cur = l.find((t) => t.status === 'doing') ?? l.find((t) => t.status === 'todo');
  return { d: l.filter((t) => t.status === 'done' || t.status === 'skipped').length, n: l.length, cur: cur?.text ?? 'every step done' };
}
const todoBar = (a) => { const x = todoNow(a); return x ? `<div class="tdbar" title="${x.d} of ${x.n} steps"><span class="tdn">${x.d}/${x.n}</span><span class="tdtrack"><i style="transform:scaleX(${(x.d / x.n).toFixed(3)})"></i></span><span class="ell">${esc(x.cur)}</span></div>` : ''; };
const TDMARK = { done: '<svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>', doing: '<i></i>', skipped: '<svg viewBox="0 0 16 16"><path d="M4 8h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>', todo: '' };
const todoList = (l) => `<ol class="todo">${l.map((t) => `<li data-s="${esc(t.status)}"><span class="tdbox">${TDMARK[t.status] ?? ''}</span><span>${esc(t.text)}</span></li>`).join('')}</ol>`;

const deployLine = (r) => (r.ops?.length ? `${r.ops.filter((o) => o.status === 'done').length} of ${r.ops.length} done${r.stage === 'deploy' ? ' · running' : ''}` : r.ops_none ? 'nothing to deploy' : r.tasks.length ? 'no operations planned' : 'planned with the tasks');
function deployView(r) {
  const ag = agentsOf(r).filter((a) => a.job === 'deploy');
  const live = ag.filter(isActive);
  return `<div class="page">${crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['DEPLOY'])}
    <h2 class="tight">DEPLOY <span class="faint">${esc(r.id)}</span></h2>
    <p class="muted">What production needs from this release: planned by the task manager with the tasks, run by a developer only after QAQC passes. ${esc(deployLine(r))}.</p>
    ${live.length ? `<div class="agents one">${live.map(agentCard).join('')}</div>${live.filter((a) => a.todo?.length).map((a) => `<section class="card"><h3 class="h">${esc(a.id)}'s task list</h3>${todoList(a.todo)}</section>`).join('')}` : ''}
    ${opsCard(r) || `<div class="empty small">${r.tasks.length ? 'This release was planned before release operations existed: nothing runs here.' : 'The task manager plans the operations with the tasks.'}</div>`}
    ${ag.filter((a) => !isActive(a)).map(sessionCard).join('')}</div>`;
}

function qaqcView(r) {
  return `<div class="page">${crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['QAQC'])}
    <h2 class="tight">QAQC <span class="faint">${esc(r.id)}</span></h2>
    <p class="muted">Planned by the task manager; one QAQC agent per aspect, each writes its own document. Only a real failure (broken, data or security) fails an aspect and opens a patch; the rest goes to jo later.</p>
    ${r.qaqcPlan?.length ? aspectGrid(r) : '<div class="empty small">No QAQC plan yet.</div>'}</div>`;
}

function aspectView(r, id) {
  const a = r.qaqcPlan?.find((x) => x.id === id);
  if (!a) return empty('No such aspect.');
  const run = r.qaqc.find((q) => q.aspect === id);
  const ag = run?.agent && S().agents.find((x) => x.id === run.agent);
  crumbs(['Releases', '#/'], [esc(r.id), href('r', r.id)], ['QAQC', href('r', r.id, 'qaqc')], [esc(a.title)]);
  const strip = `<div class="docstrip">${run?.status === 'done' ? verdictChip(run.verdict) : run ? statusChip('doing') : verdictChip(null)}
    ${run ? `<a class="row gap6" href="${href('a', run.agent)}">${avatar('qaqc', true)}<span class="mono faint">${esc(run.agent)}</span></a>` : ''}
    <span class="grow ell">${esc(run?.summary ?? `Why: ${a.why}`)}</span>
    ${run?.failures?.length ? `<span class="fails-inline">${run.failures.map((f) => `<span class="fchip" data-sev="${esc(f.sev)}" title="${esc([f.where, f.proof].filter(Boolean).join(' | ') || f.detail || '')}">${esc(f.sev)} · ${esc(f.title)}</span>`).join('')}</span>` : ''}</div>`;
  if (run?.doc) { const f = frame(docUrl(run.doc), a.title); return `<div class="stack">${strip}${f}</div>`; }
  return `<div class="page">${strip}${!run ? '<div class="empty small">Runs when every task is done.</div>' : '<div class="empty small">No QAQC document yet.</div>'}${ag && isActive(ag) ? `<div class="agents one">${agentCard(ag)}</div>` : ''}</div>`;
}

// ── the main room ─────────────────────────────────────────────────────
function bubble(m, mini = false) {
  if (['roadmap', 'release'].includes(m.kind)) {
    return `<div class="sys">${m.release ? `<a href="${href('r', m.release)}">${esc(m.text)}</a>` : esc(m.text)}<span class="faint">${clock(m.at)}</span></div>`;
  }
  const me = isMe(m.from);
  const q = m.kind === 'question' ? S().questions.find((x) => x.id === m.question) : null;
  let extra = '';
  let text = m.text;
  if (q && !mini) {
    const ob = obAnswer(q.id);
    const refused = ob && obBad(ob) && q.status !== 'open' ? `<div class="qlock bad">${obState(ob)}</div>` : '';
    const reopen = ui.changing.has(q.id) && q.status === 'answered' && q.defaulted && !q.changed;
    if (q.status === 'open') extra = qForm(q, 'Send answers', ob);
    else if (reopen) { ui.sel[q.id] ??= { ...q.answers }; extra = `${refused}${qForm(q, 'Change answers', ob && !obBad(ob) ? ob : null)}`; }
    else if (q.status === 'answered') extra = refused + (ob && !obBad(ob) ? qForm(q, 'Change answers', ob) : qAnswered(q));
    else extra = refused + qWithdrawn(q);
    text = ''; // the card's head says what it asks (C5)
  }
  const tag = m.kind === 'feature' || m.kind === 'bug'
    ? `<span class="tag" data-k="${m.kind}">${m.kind}</span>${m.status ? `<span class="tag st" data-s="${esc(m.status)}">${esc({ new: 'sent', working: 'being worked on', done: 'handled' }[m.status] ?? m.status)}</span>` : ''}`
    : m.kind === 'question' && (mini || !q) ? `<span class="tag" data-k="question">question from ${esc(pname(q?.from ?? 'product-owner'))}</span>` : '';
  const by = m.from === 'agent' ? m.role : me ? 'owner' : q && q.agent ? q.from : 'lead';
  return `<div class="bub${me ? ' me' : ''}${q?.status === 'open' ? ' ask' : ''}${q && q.status !== 'withdrawn' ? ' wide qcard' : ''}${q?.status === 'withdrawn' ? ' gone' : ''}">${avatar(by)}<div class="bb">
    ${me ? toLine(m) : ''}${tag ? `<div class="tags">${tag}</div>` : ''}${text ? `<div class="bt"${me ? '' : ` data-say="c-${esc(m.id)}"`}>${esc(text)}</div>` : ''}${fileChips(q && !mini ? attsOf(m) : msgFiles(m), m.id)}${m.outcome ? `<div class="outcome">${esc(m.outcome)}</div>` : ''}${extra}
    <div class="bm">${me ? '' : sayBtn(`c-${esc(m.id)}`)}${me ? 'You' : esc(by === 'lead' ? 'Lead' : short(by, m.agent ?? q?.agent))} · ${clock(m.at)}${me ? leadMark(m) : ''}</div>${me && m.rerouted ? `<div class="rerouted">${esc(rerouteText(m.rerouted))}</div>` : ''}</div></div>`;
}
/** S4, I8: where an owner's message went, above its bubble: "To Developer A187", "To Product owner A51 · added to its
 *  request" (A5). A 1.2.x engine stores to as a list, 1.3.0 as one id with toRole; one rerouted (A6) went to the lead. */
function toLine(m) {
  const ids = Array.isArray(m.to) ? m.to : m.to ? [m.to] : [];
  if (!ids.length || m.rerouted || m.kind === 'answer') return '';
  const who = ids.map((id) => short(ids.length === 1 && m.toRole ? m.toRole : agent(id)?.role, id)).join(', ');
  return `<div class="toline">To ${esc(who)}${m.added ? ' · added to its request' : ''}</div>`;
}
const rerouteText = (id) => `${id} had finished, so this went to the lead as a feature.`;
// L1 (C74): the lead's "taken" on an owner's feature or bug: a thumbs-up drawn as an SVG path (never an emoji or a
// pictographic character), in --ok, in a 20 px pill right of the time. An item without reactions draws none.
const THUMB = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4.75 7v6.5H2.25V7zM4.75 7.4 7.4 2.2c.95 0 1.75.85 1.6 1.85L8.7 6.25h3.55c.95 0 1.65.9 1.45 1.8l-.95 4.3a1.45 1.45 0 0 1-1.4 1.15H4.75" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" stroke-linecap="round"/></svg>';
function leadMark(m) {
  const r = (Array.isArray(m.reactions) ? m.reactions : []).find((x) => x && x.by === 'lead' && x.kind === 'thumbsup');
  if (!r) return '';
  const at = hhmm(typeof r.at === 'number' ? r.at : Date.parse(r.at));
  return `<span class="react" role="img" aria-label="Lead: taken" title="${at ? `Lead took it at ${at}` : 'Lead took it'}">${THUMB}</span>`;
}

// A question to the owner: the video that explains it, then ONE form with every decision. Picking an option only
// selects it (no request); nothing goes anywhere until Send answers. Selections live in ui.sel, outside the HTML,
// so the page can re-render without reloading the video.
const formOf = (q) => q.form ?? [{ id: 'answer', q: q.text, options: q.options ?? [], recommended: null, why: '' }];
const mediaUrl = (v) => `${BASE}/media/${encodeURIComponent(v)}`;
// Offline, only what this device saved opens: a video, picture or file never opened online shows what it is
// instead of a browser error. Asked once per offline spell (the service worker's cache, else a request it answers).
// A video, picture or document already on screen is loaded: it stays as it is, whatever the cache says. Going
// offline once swapped a playing video for "Looking for the saved copy" and then a new iframe at 0:00 (1.0.0 F30, F25).
ui.media = new Map();
function onScreen(url) {
  for (const el of document.querySelectorAll?.('iframe, img, audio') ?? []) if (el.getAttribute('src') === url) return true;
  return false;
}
function savedOffline(url) {
  if (!ui.offline || DEMO) return 'yes';
  if (onScreen(url)) return 'yes';
  const v = ui.media.get(url);
  if (v) return v;
  ui.media.set(url, 'checking');
  (async () => {
    let ok = false;
    try { ok = !!(await caches?.match(url, { ignoreSearch: true })); } catch {}
    // web/sw.js answers what it never saved with its own placeholder, marked x-orch-offline: not-saved
    if (!ok) { try { const r = await fetch(url); ok = r.ok && r.headers.get('x-orch-offline') !== 'not-saved'; r.body?.cancel?.().catch?.(() => {}); } catch {} }
    ui.media.set(url, ok ? 'yes' : 'no');
    schedule();
  })();
  return 'checking';
}
const notSaved = (what) => `<div class="mph">This ${what} was not saved offline. It opens when orch is back.</div>`;
const looking = '<div class="mph faint">Looking for the saved copy</div>';
function mediaFrame(url, title) {
  const st = savedOffline(url);
  if (st !== 'yes') return st === 'no' ? notSaved('video') : looking;
  return `<iframe class="video" title="${title}" src="${url}" allow="autoplay *; fullscreen *" allowfullscreen></iframe>`;
}
/** A form answer in the outbox (or just delivered and not yet in the state): the form shows it, locked. */
const obAnswer = (qid) => waiting((x) => obKind(x) === 'question.answer' && x.args?.question === qid).at(-1) ?? ui.sentAns[qid] ?? null;
// C5: the form card. Its head (title, who asks, "n of N answered"), the video, each question with its options as
// pills (the recommended one outlined and marked, nothing picked on open), "Other..." for the owner's own words (up
// to 300 characters), a note, and one Send: "Answer 3 more" until every question is picked.
ui.sending = new Set(); // question ids whose answers are on their way (Send pressed, the engine not answered yet)
ui.otherOpen = new Set(); // "<qid>/<id>": the Other... field is open
ui.changing = new Set(); // question ids the owner reopened with "Change answers"
const OTHER_MAX = 300;
const qHead = (q, form) => `<div class="qhead"><b class="qtitle">${esc(q.text)}</b><span class="faint small">${esc(pname(q.from ?? 'product-owner'))} · <span class="qprog" id="prog-${esc(q.id)}">0 of ${form.length} answered</span></span></div>`;
// K6: a form's video is one chip in the card's head, above the questions; it opens the lightbox like any chip.
// 1.2.5 L2: the chip names its question message (msg), so the lightbox finds it in the thread's list.
const qVideo = (q) => { const v = vidOf(q); const m = (S().chat ?? []).find((x) => x.kind === 'question' && x.question === q.id); return v ? `<div class="qvchip">${fileChips([m ? { ...v, msg: m.id } : v], `q-${q.id}`)}</div>` : ''; };
const sendLabel = (n, of) => (n >= of ? 'Send answers' : `Answer ${of - n} more`);
function qForm(q, send = 'Send answers', lock = null) {
  const form = formOf(q);
  if (lock) return qLocked(q, form, lock);
  return `<div class="qform" data-q="${esc(q.id)}" data-send="${esc(send)}">${qHead(q, form)}
${qVideo(q)}
    <ol class="qlist">${form.map((x, i) => `<li class="qitem" data-id="${esc(x.id)}"><div class="qq"><span class="qn">${i + 1}</span><span>${esc(x.q)}</span></div>
      <div class="qopts" role="radiogroup" aria-label="${esc(x.q)}">${x.options.map((o, k) => `<button type="button" class="qopt${x.recommended === k ? ' rec' : ''}" role="radio" aria-checked="false" data-pick="${esc(q.id)}" data-id="${esc(x.id)}" data-text="${esc(o)}">${esc(o)}${x.recommended === k ? '<em>Recommended</em>' : ''}</button>`).join('')}<button type="button" class="qopt qoth" role="radio" aria-checked="false" data-othpick="${esc(q.id)}" data-id="${esc(x.id)}">Other...</button></div>
      <input class="qother" id="oth-${esc(q.id)}-${esc(x.id)}" data-other="${esc(q.id)}" maxlength="${OTHER_MAX}" placeholder="Your own answer" aria-label="Your own answer" hidden ${DEMO ? 'disabled' : ''} name="search-other" ${NOFILL}>
      ${x.why ? `<div class="qwhy">${esc(x.why)}</div>` : ''}</li>`).join('')}</ol>
    <textarea class="qnote" id="note-${esc(q.id)}" rows="2" placeholder="Add a note (optional)" ${DEMO ? 'disabled' : ''} name="search-note" ${NOFILL}></textarea>
    <div class="qsend"><button class="btn primary" data-submit="${esc(q.id)}" disabled>${esc(sendLabel(0, form.length))}</button></div></div>`;
}
/** The owner's answer, waiting to be sent (or refused, or on its way): the picks and the note stay, locked. */
// B2: an answer the engine has not taken 3 s after it was put in the outbox waits (the moment the X6 toast says so).
// Read from the entry itself, so a reload, a discard or a change of answers never leaves a stale state.
const ansWaits = (ob) => !!ui.offline || Date.now() - Date.parse(ob?.at ?? 0) >= 3000;
function qLocked(q, form, ob) {
  const ans = ob.args?.answers ?? {};
  // B2: online and on its way (or delivered, the state follows in a moment): "Sending...". The waiting text only offline
  // or once the engine did not answer in time (the outbox holds it), never while the request is in flight.
  const sending = !obBad(ob) && (ui.sentAns[q.id] === ob || !ansWaits(ob));
  return `<div class="qform locked" data-q="${esc(q.id)}" data-locked="1">${qHead(q, form).replace(/0 of (\d+) answered/, (z, n) => `${n} of ${n} answered`)}
${qVideo(q)}
    <ol class="qlist">${form.map((x, i) => `<li class="qitem decided" data-id="${esc(x.id)}"><div class="qq"><span class="qn">${i + 1}</span><span>${esc(x.q)}</span></div>
      <div class="qopts" role="radiogroup">${x.options.map((o, k) => `<button type="button" class="qopt${x.recommended === k ? ' rec' : ''}${ans[x.id] === o ? ' on' : ''}" role="radio" aria-checked="${ans[x.id] === o}" disabled>${esc(o)}</button>`).join('')}</div>
      ${ans[x.id] && !x.options.includes(ans[x.id]) ? `<div class="qother lockedv">${esc(ans[x.id])}</div>` : ''}</li>`).join('')}</ol>
    ${ob.args?.note ? `<div class="qnote lockedv">${esc(ob.args.note)}</div>` : ''}
    <div class="qsend qlock${obBad(ob) ? ' bad' : ''}">${obBad(ob) ? obState(ob) : sending ? '<span class="faint">Sending...</span>' : '<span class="obwait"><span class="clockic">◷</span> Answer waiting to send</span>'}</div></div>`;
}
/** Sent, or settled with the recommended answers: the card folds to a summary (C5 states). */
function qAnswered(q) {
  const form = formOf(q);
  const ans = q.changed?.answers ?? q.answers ?? { [form[0].id]: q.answer };
  const note = q.changed ? q.changed.note : q.note;
  const can = q.defaulted && !q.changed; // the engine takes a change only of answers it went on with by itself
  const line = q.defaulted && !q.changed
    ? `<div class="qdef">${warn('No answer')}No answer in 20 min: went on with the recommended answers at ${clock(q.answered_at)}</div>`
    : `<div class="qsent">Sent ${clock(q.changed?.at ?? q.answered_at)}</div>`;
  return `<div class="qdone" data-q="${esc(q.id)}">${qHead(q, form).replace(/0 of (\d+) answered/, (z, n) => `${n} of ${n} answered`)}${qVideo(q)}<ol>${form.map((x) => `<li><span class="faint">${esc(x.q)}</span><b>${esc(ans[x.id] ?? '')}</b></li>`).join('')}</ol>${note ? `<div class="faint small">Note: ${esc(note)}</div>` : ''}
    <div class="qsend">${line}${can && !DEMO ? `<button class="btn small" data-qchange="${esc(q.id)}">Change answers</button>` : ''}</div></div>`;
}
/** B3: "Withdrawn by the product owner at 06:59", the same for every persona ("the developer team", "the lead"). */
const withdrawnText = (q) => `Withdrawn by the ${pname(q.from ?? 'product-owner').toLowerCase()} at ${hhmm(q.withdrawn_at)}`;
const qWithdrawn = (q) => `<div class="qform gone" data-q="${esc(q.id)}"><b class="qtitle">${esc(q.text)}</b><div class="faint">${esc(withdrawnText(q))}</div>${qVideo(q)}</div>`;
/** What the owner picked for one decision: their own words (Other..., not empty) win over a picked option. */
function qValue(qid, id) {
  const open = ui.otherOpen.has(`${qid}/${id}`);
  const other = open ? document.getElementById(`oth-${qid}-${id}`)?.value.trim().slice(0, OTHER_MAX) : '';
  return other || (open ? '' : ui.sel[qid]?.[id] || '');
}
/** Puts ui.sel back on the pills and counts what is decided (after every render and every click). Writes a
 *  property only when it differs, so an idle form is no change at all (ST1). */
function syncForms() {
  const set = (el, attr, v) => { if (el && el.getAttribute(attr) !== v) el.setAttribute(attr, v); };
  for (const f of document.querySelectorAll('.qform:not([data-locked]):not(.gone)')) {
    const qid = f.dataset.q;
    const items = [...f.querySelectorAll('.qitem')];
    const busy = ui.sending.has(qid);
    let n = 0;
    for (const it of items) {
      const id = it.dataset.id;
      const open = ui.otherOpen.has(`${qid}/${id}`);
      for (const b of it.querySelectorAll('.qopt')) {
        const on = b.classList.contains('qoth') ? open : !open && ui.sel[qid]?.[id] === b.dataset.text;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        set(b, 'aria-checked', String(on));
        if (b.disabled !== (busy || DEMO)) b.disabled = busy || DEMO;
      }
      const o = document.getElementById(`oth-${qid}-${id}`);
      if (o && o.hidden !== !open) o.hidden = !open;
      const done = !!qValue(qid, id);
      if (it.classList.contains('decided') !== done) it.classList.toggle('decided', done);
      if (done) n += 1;
    }
    const pg = f.querySelector('.qprog');
    const pt = `${n} of ${items.length} answered`;
    if (pg && pg.textContent !== pt) pg.textContent = pt;
    const b = f.querySelector('[data-submit]');
    const label = busy ? 'Sending...' : n === items.length ? (f.dataset.send || 'Send answers') : sendLabel(n, items.length);
    if (b && b.textContent !== label) b.textContent = label;
    const off = DEMO || busy || n !== items.length;
    if (b && b.disabled !== off) b.disabled = off;
  }
}
// X6: what the toast says once Send answers was pressed: sent only when the engine confirmed it; an answer that went
// to the outbox (offline, or no answer from the engine within 3 s) waits, and says so, like its card.
const ANSWER_TOAST = { sent: 'Answers sent; the agent carries on.', waiting: 'Answers waiting to send' };
const answerToast = (out) => (out && out.error ? `Not delivered: ${refusalText(out)}` : ANSWER_TOAST[out === 'sent' ? 'sent' : 'waiting']);

// The main room: the owner, the lead, and every agent that came to talk to them. The log, the line of who is at work and the
// composer are three parts that redraw on their own, so a new message never reloads a playing video or a half-filled form.
const openTalks = () => (S().talks ?? []).filter((t) => t.status === 'open');
const talkOf = (id) => openTalks().find((t) => t.agent === id);
const ONE = { 'product-owner': 'Product owner', 'task-manager': 'Task manager', developer: 'Developer', qaqc: 'QAQC' };
const short = (role, id) => `${ONE[role] ?? pname(role)} ${id ?? ''}`.trim();

function roomSys(m) { // an agent comes in, an agent leaves with what was settled
  const a = agent(m.agent);
  const r = a?.release && rel(a.release);
  const name = `<a class="idl" href="${href('a', m.agent)}">${esc(short(m.role, m.agent))}</a>`;
  if (m.kind === 'join') return `<div class="sys join2">${avatar(m.role, true)}<span>${name} came in${a?.task ? ` from ${esc(a.task)}` : ''}: ${esc(m.text)}</span><span class="faint">${clock(m.at)}</span></div>`;
  return `<div class="sys left2" data-by="${esc(m.by)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${name} left${m.text ? `: ${isMe(m.by) ? 'you ended the talk' : rich(m.text, r)}` : ''}</span><span class="faint">${clock(m.at)}</span></div>`;
}
// F3: a .webm the server calls a video is a Video chip; a voice note the page recorded (voice-<time>.webm) plays inline.
const isSound = (a) => { const n = attName(a); return /\.(webm|ogg|oga|m4a|mp3|wav|aac|opus)$/i.test(n) && !(a && typeof a === 'object' && a.kind === 'video' && !/^voice-/.test(n)); };
// ── the thread layout (C1, C2): messages, and a 320 px right rail from 1280 px wide ─────────────────────────────
// Below 1280 px the rail is a sheet ("Files N" in the top bar): from the right (360 px) down to 820 px, from the
// bottom (80% high) under it. On a wide screen its head closes it; the choice is kept on this device. The rail's body
// is web/files.js's (window.orchFiles.rail); without that file the rail lists plain names.
const WIDE = matchMedia('(min-width: 1280px)');
if (localStorage.getItem('orch.rail') === 'closed') document.body.classList.add('rail-closed');
const tlay = (inner, cls = '') => (ui.hasRail = true) && `<div class="tlay${cls}">${inner}<aside class="rail" id="rail" data-own aria-label="Files, people and progress"></aside></div>`;
/** A file as the rail lists it: the I5 object (or a plain path, old items) with the message it came with. */
const fileUrl = (f) => `${BASE}/file/${encodeURIComponent(String(f).split('/').pop())}`;
const attName = (a) => String((a && typeof a === 'object' ? a.name ?? a.url : a) ?? '').split('/').pop().replace(/^\d{13}-/, '');
const withMsg = (a, msg) => (a && typeof a === 'object' ? { ...a, msg } : { name: String(a).split('/').pop(), url: fileUrl(a), msg });
// I5: the payload lists each item's files as { name, url, bytes, kind } beside its stored paths (an old lib/ has the
// paths only: names, "File", no size).
const attsOf = (m) => (Array.isArray(m?.files) ? m.files : Array.isArray(m?.attachments) ? m.attachments : []);
// 1.2.4 K1, K2: a message's own video (m.video, a form's q.video) is a file chip like its attachments, never a frame
// in the bubble (F142: an R&D page squeezed into 738 x 414 px, Files 0). The payload's videoFile gives its name and
// size (lib/server.mjs, every lib since 1.2.0); with none, the stored name and no size. Kind: a q-*.html (the engine
// writes it from a .tsvg) or a .tsvg.zip is a Video; any other .html is a Video when it is a TSVG page, else a Page.
// What the lightbox learned from the file itself wins over the name.
// The page cannot read the file without downloading it (and the service worker saving it), so it goes by what the
// lightbox learned when it was opened, else by size: a TSVG page carries its player inline, never under 400 KB here
// (the smallest of the repository's is 786 KB), while compare pages and playgrounds are tens of KB.
const VIDEO_MIN = 400 * 1024;
function vidKind(name, url, bytes) {
  const n = String(name).toLowerCase();
  if (/\.tsvg\.zip$/.test(n)) return 'video';
  if (!/\.html?$/.test(n)) return window.orchFiles?.kindOf?.(n) ?? 'video';
  const k = window.orchFiles?.learned?.(url);
  if (k) return k;
  if (/^q-[^/]*\.html$/.test(n)) return 'video';
  return typeof bytes === 'number' && bytes < VIDEO_MIN ? 'page' : 'video';
}
const vidOf = (x) => {
  if (!x || typeof x.video !== 'string' || !x.video) return null;
  const f = x.videoFile && typeof x.videoFile === 'object' ? x.videoFile : null;
  const name = String(f?.name || x.video).split('/').pop();
  const url = f?.url || mediaUrl(x.video);
  const bytes = f ? (typeof f.bytes === 'number' ? f.bytes : f.bytes === null ? null : undefined) : undefined;
  return { name, url, bytes, kind: vidKind(name, url, bytes), video: true };
};
/** A message's files as its chips show them: its own video first (a form's, for a question message), then its
 *  attachments in their order; an attachment that is that same video is the one chip (K7). */
function msgFiles(m) {
  const q = m?.kind === 'question' && !m.video ? (S().questions ?? []).find((x) => x.id === m.question) : null;
  const v = vidOf(m?.video ? m : q);
  const l = attsOf(m);
  if (!v) return l;
  // a url is percent-encoded (a bad one stays as it is); a stored path is the name itself
  const dec = (u) => { try { return decodeURIComponent(u); } catch { return u; } };
  const leafOf = (a) => (a && typeof a === 'object' ? (a.url ? dec(String(a.url).split('?')[0].split('/').pop()) : String(a.name ?? '').split('/').pop()) : String(a ?? '').split('/').pop());
  const vl = leafOf({ url: v.url });
  return [v, ...l.filter((a) => leafOf(a) !== vl && !(a && typeof a === 'object' && a.url && a.url === v.url))];
}
const filesOf = (msgs) => msgs.flatMap((m) => msgFiles(m).filter((a) => !isSound(a)).map((a) => withMsg(a, m.id))).reverse(); // newest first
/** The release bars of the rail's Progress: DEV, QAQC, DEPLOY done / total. */
function releaseBars(r) {
  if (!r) return '<p class="faint small">No release building</p>';
  const bar = (label, d, n) => `<div class="pbar"><span>${label}</span><span class="pbt"><i style="width:${n ? Math.round((100 * d) / n) : 0}%"></i></span><span class="mono">${d}/${n}</span></div>`;
  return `<div class="pbars"><a class="pbr" href="${href('r', r.id)}"><b class="v">${esc(r.id)}</b> ${stageChip(r.stage)}</a>${bar('DEV', r.tasks.filter((t) => t.status === 'done').length, r.tasks.length)}${bar('QAQC', r.qaqc.filter((q) => q.status === 'done').length, r.qaqcPlan?.length ?? 0)}${bar('DEPLOY', (r.ops ?? []).filter((o) => o.status === 'done').length, (r.ops ?? []).length)}</div>`;
}
// A1, A2: the rail of an agent (its drawer is open) and of a task. Agent: persona, id, state dot and word; Progress:
// "Task list d / n" and every step with its state. An agent that left keeps its last task list.
const AG_STATE = { running: 'running', waiting: 'waiting', resume: 'waiting', queued: 'waiting', done: 'done' };
const agState = (a) => (a.inRoom ? 'waiting' : pausedWait(a) ? 'paused' : AG_STATE[a.status] ?? 'left');
const AG_DOT = { running: 'running', waiting: 'waiting', paused: 'left', done: 'done', left: 'left' };
const railAgent = (a) => `<ul class="ofr-people"><li class="ofr-p" data-key="p-${esc(a.id)}"><span class="ofr-dot ${AG_DOT[agState(a)]}" title="${esc(agState(a))}"></span><span class="ofr-pn">${esc(pname(a.role))}</span><span class="ofr-pid">${esc(a.id)}</span><span class="ofr-ps">${esc(agState(a))}</span></li></ul>`;
const railSteps = (l) => `<ol class="todo rsteps">${l.map((t) => `<li data-s="${esc(t.status)}"><span class="tdbox">${TDMARK[t.status] ?? ''}</span><span class="grow">${esc(t.text)}</span><span class="rsw">${esc(t.status)}</span></li>`).join('')}</ol>`;
/** The task's state for a rail with no agent: todo, blocked (waits for a task not done), doing, done, ... */
const taskState = (r, t) => (t.status === 'todo' && t.deps.some((x) => r.tasks.find((y) => y.id === x)?.status !== 'done') ? 'blocked' : t.status);
/** Every file one agent attached in this project's threads (the room, every release thread, R&D), newest first. */
const agentFiles = (id) => filesOf([...(S().chat ?? []), ...S().releases.flatMap((r) => r.thread), ...(S().rnd?.sessions ?? []).flatMap((x) => x.messages ?? [])].filter((m) => m.agent === id).sort((x, y) => Date.parse(x.at) - Date.parse(y.at)));
function agentRailData(key, files, a, none) {
  const l = a?.todo ?? [];
  const d = l.filter((t) => t.status === 'done' || t.status === 'skipped').length;
  return {
    key, files, people: [],
    agent: a ? railAgent(a) : '<p class="ofr-empty">No agent yet</p>',
    progressTitle: l.length ? `Task list ${d} / ${l.length}` : 'Progress',
    progress: l.length ? railSteps(l) : a ? '<p class="ofr-empty">No task list yet</p>' : none,
  };
}
const todoProgress = (todo) => { const l = todo ?? []; const d = l.filter((t) => t.status === 'done').length; return l.length ? `<div class="pbar"><span>Steps</span><span class="pbt"><i style="width:${Math.round((100 * d) / l.length)}%"></i></span><span class="mono">${d}/${l.length}</span></div>${todoList(l)}` : '<p class="faint small">No task list yet</p>'; };
/** What the rail holds for the thread on screen ("What the rail holds, per thread"), or null on a page with no rail. */
function railData() {
  const [a, b, c, d] = ui.route;
  if (HOME && a !== 'rnd') return null;
  // A1: while an agent's drawer is open, the rail is that agent's; closing it gives the thread's rail back.
  const ag = !HOME && ui.drawer && agent(ui.drawer.id);
  if (ag) return agentRailData(`agent:${ag.id}`, agentFiles(ag.id), ag, '');
  if (a === 'chat') {
    const talks = S().talks ?? [];
    const seen = new Set();
    const people = [{ role: 'lead', id: null, name: 'Lead', state: null }, { role: 'owner', id: null, name: 'You', state: null }];
    for (const t of [...talks].reverse()) {
      if (seen.has(t.agent)) continue;
      seen.add(t.agent);
      people.push({ role: t.role, id: t.agent, name: short(t.role, null), state: t.status === 'open' ? (t.asks_at ? 'waiting' : 'running') : 'left' });
    }
    return { key: 'chat', files: filesOf(S().chat ?? []), people, progress: releaseBars(current()) };
  }
  if (a === 'r' && c === 'thread') {
    const r = rel(b);
    if (!r) return null;
    const by = new Map();
    for (const m of r.thread) { const k = m.agent ?? m.by ?? 'lead'; if (!by.has(k)) by.set(k, { role: m.by ?? 'lead', id: m.agent ?? null, name: pname(m.by ?? 'lead'), state: m.agent ? (agent(m.agent)?.status === 'running' ? 'running' : agent(m.agent)?.status === 'waiting' ? 'waiting' : null) : null }); }
    return { key: `thread:${r.id}`, files: filesOf(r.thread), people: [...by.values()], progress: releaseBars(r) };
  }
  if (a === 'r' && c === 't') { // A2: the agent building the task; files of the task's remarks and notes
    const r = rel(b);
    const t = r?.tasks.find((x) => x.id === d);
    if (!t) return null;
    const ta = t.agent && agent(t.agent);
    return agentRailData(`task:${b}:${d}`, filesOf(r.thread.filter((m) => m.task === t.id)), ta || null, `<p class="ofr-empty">Task ${esc(taskState(r, t))}</p>`);
  }
  if (a === 'rnd' || a === 'setup') {
    const s = rndCur();
    const people = [{ role: AGV(), id: s?.id ?? null, name: HOME ? 'Main agent' : SETUP() ? 'Setup Agent' : 'R&D', state: s?.status === 'running' ? 'running' : null }, { role: 'owner', id: null, name: 'You', state: null }];
    let progress;
    if (HOME || SETUP()) progress = todoProgress(s?.todo);
    else {
      const l = s ? leadMsgs().filter((m) => m.thread === s.id) : [];
      progress = l.length ? `<ul class="rmlist">${l.map((m) => `<li><span class="mono">${esc(m.id)}</span> to ${esc(projName(m.to, m.toName))} <span class="chip ts" data-s="${m.status === 'sent' ? 'done' : m.status === 'rejected' ? 'failed' : 'waiting'}">${esc(m.status)}</span></li>`).join('')}</ul>` : '<p class="faint small">No R&amp;D message from this thread</p>';
    }
    return { key: `rnd:${s?.id ?? 'new'}`, files: filesOf(s?.messages ?? []), people, progress };
  }
  return null;
}
/** The plain rail, while web/files.js is not there (I10): names only, never an error. */
function plainRail({ files, people, progress, agent: ah, progressTitle }) {
  if (ah != null) return `<div class="prail"><div class="prh"><b>Files <span class="n">${files.length}</span></b><button class="iconbtn" type="button" data-of-close-rail="1" aria-label="Close">${XMARK}</button></div>
    <section><ul class="plain">${files.map((f) => `<li><a href="${esc(f.url ?? '')}" target="_blank" rel="noopener">${esc(attName(f))}</a></li>`).join('') || '<li class="faint">No files yet</li>'}</ul></section>
    <section><h3>Agent</h3>${ah}</section><section><h3>${esc(progressTitle)}</h3>${progress}</section></div>`;
  return `<div class="prail"><div class="prh"><b>Files <span class="n">${files.length}</span></b><button class="iconbtn" type="button" data-of-close-rail="1" aria-label="Close">${XMARK}</button></div>
    <section><ul class="plain">${files.map((f) => `<li><a href="${esc(f.url ?? '')}" target="_blank" rel="noopener">${esc(attName(f))}</a></li>`).join('') || '<li class="faint">No files yet</li>'}</ul></section>
    <section><h3>People <span class="n">${people.length}</span></h3><ul class="plain">${people.length > 1 || people.some((p) => p.id) ? people.map((p) => `<li>${esc(p.name)}${p.id ? ` <span class="mono faint">${esc(p.id)}</span>` : ''}${p.state ? ` <span class="faint">${p.state}</span>` : ''}</li>`).join('') : '<li class="faint">No one else here</li>'}</ul></section>
    <section><h3>Progress</h3>${progress}</section></div>`;
}
const XMARK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
function syncRail() {
  const el = $('#rail');
  const rd = el && ui.hasRail ? railData() : null;
  ui.railKey = null; // 1.2.5 L2: the lightbox steps the list of the rail drawn here (filesCtx thread)
  if (!el || !rd) { document.body.classList.remove('rail-sheet'); return; }
  const F = window.orchFiles;
  let html = '';
  if (F?.rail) { try { html = rd.agent != null ? agentRail(F.rail(rd), rd) : F.rail(rd); ui.railKey = rd.key; } catch (e) { console.error(e); html = plainRail(rd); } } else html = plainRail(rd);
  put(el, html);
}
/** web/files.js draws the head and the Files section; an agent's rail puts Agent and its task list after them. */
function agentRail(base, rd) {
  const i = base.indexOf('<section class="ofr-sec" data-key="ofr-people">');
  if (i < 0) return plainRail(rd);
  return `${base.slice(0, i)}<section class="ofr-sec" data-key="ofr-agent"><h3>Agent</h3>${rd.agent}</section>
  <section class="ofr-sec" data-key="ofr-progress"><h3>${esc(rd.progressTitle)}</h3><div class="ofr-prog">${rd.progress}</div></section>
</div>`;
}
const railCount = () => railData()?.files.length ?? 0;
/** The top bar's "Files N": on a wide screen only while the rail is closed; under 1280 px it opens the sheet. */
const railButton = () => `<button class="btn small railbtn" id="railBtn" type="button" aria-controls="rail" aria-expanded="${document.body.classList.contains('rail-sheet')}">Files ${railCount()}</button>`;
function railToggle(open) {
  if (WIDE.matches) {
    document.body.classList.toggle('rail-closed', !open);
    try { localStorage.setItem('orch.rail', open ? 'open' : 'closed'); } catch {}
  } else document.body.classList.toggle('rail-sheet', open);
  render();
}
/** "Go to message" in the lightbox: scrolls the thread to the message and marks it for 2 s. */
function goToMsg(key) {
  document.body.classList.remove('rail-sheet');
  const el = document.querySelector(`[data-key="${CSS.escape(String(key))}"]`) ?? document.getElementById(`m-${key}`);
  if (!el) return goTo(key);
  el.scrollIntoView({ block: 'center' });
  ui.flash = { key: String(key), until: Date.now() + 2000 };
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 2000);
}
/** Is this file saved on the device (the lightbox asks offline)? */
const savedFile = async (url) => { try { return !!(await caches?.match(url, { ignoreSearch: true })); } catch { return false; } };

// ── the parts other files draw (I8, I9): file chips and the rail (web/files.js), R&D message cards (web/leadmsg.js) ──
// A missing file (an old cached page, a failed load) leaves window.orchFiles or orchLeadMsg undefined: the page
// shows plain names and no cards, never an error (I10).
function fileChips(l, key = '') {
  const list = Array.isArray(l) ? l : [];
  if (!list.length) return '';
  // a voice note keeps its inline player; every other file is a chip
  const sounds = DEMO ? [] : list.filter((a) => isSound(a));
  const rest = list.filter((a) => !sounds.includes(a));
  const urlOf = (a) => (a && typeof a === 'object' && a.url ? a.url : fileUrl(a));
  const off = (a) => { const st = savedOffline(urlOf(a)); return st === 'yes' ? '' : st === 'no' ? notSaved('file') : looking; };
  let chips = '';
  const F = window.orchFiles;
  if (rest.length) {
    if (F?.chips) { try { chips = F.chips(rest, key); } catch (e) { console.error(e); chips = ''; } }
    if (!chips) chips = `<div class="atts">${rest.map((a) => `<a class="att" href="${esc(urlOf(a))}" target="_blank" rel="noopener">${ic('file')}${esc(attName(a))}</a>`).join('')}</div>`;
  }
  return `${sounds.length ? `<div class="audios">${sounds.map((a) => off(a) || `<audio controls preload="none" src="${esc(urlOf(a))}" title="${esc(attName(a))}"></audio>`).join('')}</div>` : ''}${chips}`;
}
/** The names of other projects, for the R&D cards (home's list, read once for the switcher). */
// E1: the home list's name once it is read, before that (and offline with no saved list) the name stored with the item.
const projName = (id, stored = null) => (id === PROJ ? data.project?.name : (ui.home?.payload?.projects ?? []).find((p) => p.id === id)?.name) || stored || id;
const projArchived = (id) => !!(ui.home?.payload?.projects ?? []).find((p) => p.id === id)?.archived;
/** A command whose refusal the caller shows itself (web/leadmsg.js): resolves the result, rejects { error, at }. */
async function cmdStrict(name, args, opts = {}) {
  if (DEMO) throw { error: 'This is the demo: nothing changes here.' };
  if (ui.offline) throw { error: NEEDS };
  const { cid: argCid, ...rest } = args ?? {};
  const cid = opts.cid ?? argCid;
  let r;
  try { r = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args: rest, ...(cid ? { cid } : {}) }) }); } catch { throw { error: NEEDS }; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (markOffRefusal(name, data)) toast(MARK_OFF); // G1g: the card shows the refusal; the toast says what to do
    throw { error: refusalText(body), at: body.at ?? null };
  }
  return body.result;
}
// G1g (I8): while the engine runs too nice to mark its agents (payload markOff), it refuses every R&D decision.
const MARK_OFF = 'Restart orch at normal priority to decide R&D messages.';
const markOffRefusal = (name, d) => (name === 'lead.approve' || name === 'lead.reject') && !!(d?.markOff ?? d?.state?.markOff);
const leadCtx = () => ({ self: PROJ, name: projName, archived: projArchived, online: () => !ui.offline, chips: window.orchFiles?.chips ?? null, hhmm, cmd: cmdStrict, render: () => { ui.last.main = ''; schedule(); } });
const filesCtx = () => ({ online: () => !ui.offline, saved: savedFile, goTo: goToMsg, closeRail: () => railToggle(false), learned: () => schedule(), thread: () => ui.railKey ?? null });
/** The R&D message cards of a thread, as rows to merge with its messages by time (R2). */
function leadCards(s) {
  const L = window.orchLeadMsg;
  if (!s || HOME || !L?.card) return [];
  const c = leadCtx();
  return leadMsgs().filter((m) => m.thread === s.id).map((m) => { let h = ''; try { h = L.card(m, c); } catch (e) { console.error(e); } return { at: m.at, row: [`rm:${m.id}`, h] }; }).filter((x) => x.row[1]);
}
/** After a render: the components bind to what they drew. */
function bindParts() {
  const root = $('#main');
  try { window.orchFiles?.bind?.(document.body, filesCtx()); } catch (e) { console.error(e); }
  try { window.orchLeadMsg?.bind?.(root, leadCtx()); } catch (e) { console.error(e); }
}
function agentBubble(m) {
  const a = agent(m.agent);
  const t = talkOf(m.agent);
  const last = t && t.id === m.talk && !S().chat.some((x) => x.at > m.at && (x.talk === m.talk || x.to?.includes(m.agent)));
  return `<div class="bub ag${t?.asks_at && last ? ' ask' : ''}" style="--c:var(${PCOL[m.role] ?? '--text3'})">${avatar(m.role)}<div class="bb">
    <div class="rname">${esc(ONE[m.role] ?? pname(m.role))}<a class="mono" href="${href('a', m.agent)}" title="Open its session">${esc(m.agent)}${a?.task ? ` · ${esc(a.task)}` : ''}</a></div>
    <div class="bt" data-say="c-${esc(m.id)}">${mdx(m.text, a?.release && rel(a.release))}</div>${fileChips(msgFiles(m), m.id)}
    ${last && m.options?.length ? `<div class="replies qopts">${m.options.map((o) => `<button class="rep qopt" data-reply="${esc(m.agent)}" data-text="${esc(o)}" title="Sends it to ${esc(short(m.role, m.agent))}">${esc(o)}</button>`).join('')}</div>` : ''}
    <div class="bm">${sayBtn(`c-${esc(m.id)}`)}${clock(m.at)}</div></div></div>`;
}

function chatItems() {
  const s = S();
  let lastDay = '';
  const out = [];
  // Withdrawn questions fold into one line where the first of a run of them was.
  const withdrawn = (id) => s.questions.find((x) => x.id === id)?.status === 'withdrawn';
  const gone = (m, i) => m.from !== 'agent' && ((['question', 'answer'].includes(m.kind) && withdrawn(m.question))
    || (m.kind === 'ack' && /^Passed your answer/.test(m.text) && s.chat[i - 1]?.kind === 'answer' && withdrawn(s.chat[i - 1].question))); // its old reply too
  // Sessions that belong to no release (the product owner on your brief) end here; the others end in their thread.
  const ends = s.agents.filter((a) => !a.release && !isActive(a) && a.ended_at).map((a) => ({ at: a.ended_at, end: a }));
  const all = [...s.chat.map((m, i) => ({ at: m.at, m, i })), ...ends].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const { at, m, i, end } of all) {
    if (m && gone(m, i) && i > 0 && gone(s.chat[i - 1], i - 1)) continue;
    const d = day(at);
    if (d !== lastDay) out.push([`d:${d}`, `<div class="day">${esc(d)}</div>`]);
    lastDay = d;
    if (end) out.push([`e:${end.id}`, sessionCard(end)]);
    else if (gone(m, i)) {
      let n = 0;
      for (let k = i; s.chat[k] && gone(s.chat[k], k); k++) if (s.chat[k].kind === 'question') n += 1;
      out.push([m.id, `<div class="sys">${n ? `${n} question${n > 1 ? 's' : ''} withdrawn` : 'Withdrawn'}: asked again as one video and one form${s.chat.slice(i).some((x, k) => x.kind === 'answer' && gone(x, i + k)) ? ' (an answer sent by one click was not kept)' : ''}<span class="faint">${clock(m.at)}</span></div>`]);
    } else if (m.kind === 'join' || m.kind === 'leave') out.push([m.id, roomSys(m)]);
    else if (m.from === 'rnd') out.push([m.id, rndInBubble(m), true]);
    else out.push([m.id, m.kind === 'say' ? agentBubble(m) : bubble(m), !isMe(m.from)]);
  }
  for (const x of waiting((y) => y.name === 'chat.send')) out.push([`ob:${x.cid}`, pendingBubble(x)]);
  return out;
}

// S4, S5: where a Lead room message goes. One split Send button: its left part sends, its right part names the target
// and opens a menu of where it can go: Lead · Feature (the default), Lead · Bug, each agent in the room, and each
// running product owner job the engine lists (openRequests, a 1.3.0 engine only). An agent id goes out as to only
// when the payload names that agent, so an older engine never gets a field it refuses (W1).
const SEND_GROUPS = ['Lead', 'In the room', 'Working on your request'];
/** Every place a message can go, in menu order; stale (offline, a saved copy) marks the agents that may have ended. */
function sendTargets(talks, reqs, stale = false) {
  const out = [
    { key: 'lead:feature', group: 'Lead', text: 'Lead · Feature', name: 'Lead · Feature', short: 'Feature', kind: 'feature' },
    { key: 'lead:bug', group: 'Lead', text: 'Lead · Bug', name: 'Lead · Bug', short: 'Bug', kind: 'bug' },
  ];
  for (const t of talks ?? []) if (t?.agent) out.push({ key: `room:${t.agent}`, group: 'In the room', text: `${short(t.role, t.agent)} · in the room`, name: short(t.role, t.agent), short: t.agent, to: t.agent, at: t.at ?? '', stale });
  for (const r of Array.isArray(reqs) ? reqs : []) if (r?.agent && !out.some((x) => x.to === r.agent)) out.push({ key: `req:${r.agent}`, group: 'Working on your request', text: `${short(r.persona ?? 'product-owner', r.agent)} · add to its request`, name: short(r.persona ?? 'product-owner', r.agent), short: r.agent, to: r.agent, kind: 'feature', stale });
  return out;
}
/** The default: the agent that joined the room last, else Lead · Feature. */
const sendDefault = (l) => l.filter((x) => x.group === 'In the room').sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] ?? l[0];
const payloadReqs = () => data?.openRequests ?? data?.state?.openRequests ?? null;
/** S1d: what a target that has gone did, by its kind: an agent in the room left it, a product owner job finished. */
const goneText = (key) => `${key.split(':')[1] ?? ''} ${key.startsWith('req:') ? 'finished' : 'left the room'}.`;
/** The target of the next message: the owner's pick while it is still there, else the default. A pick that ended
 *  falls back to the default once. Drawn from a payload, a toast says where the next message goes; at a press
 *  (press true) composeSend says it, so one press gives one toast (1.3.1 F129: both toasted, and "finished" for an
 *  agent that only left the room). Told at a payload, the composer drawn with it shows the fallback on Send, so the
 *  press after it sends there and tells nothing again. */
function sendTarget(l = sendTargets(openTalks(), payloadReqs(), !!ui.offline || !!data?.stale), press = false) {
  const id = ui.pick?.split(':')[1];
  const picked = ui.pick && (l.find((x) => x.key === ui.pick) ?? (!ui.pick.startsWith('lead:') && l.find((x) => x.to === id))); // A51 in the room or on its request: the same agent
  if (picked) return picked;
  const d = sendDefault(l);
  if (ui.pick) {
    if (!press) toast(`${goneText(ui.pick)} Next message goes to ${d.name}.`, 3000);
    ui.pick = null;
  }
  return d;
}
/** The menu of the target part: one group per kind of target, radio entries, the current one checked. */
function sendMenu(l, cur) {
  const groups = SEND_GROUPS.map((g) => [g, l.filter((x) => x.group === g)]).filter(([, xs]) => xs.length);
  return `<div class="sendmenu" id="sendMenu" role="menu" aria-label="Where this message goes">${groups.map(([g, xs]) => `<div class="smg" role="group" aria-label="${esc(g)}"><div class="smh" aria-hidden="true">${esc(g)}</div><div class="sml">${xs.map((x) => `<button type="button" role="menuitemradio" tabindex="-1" aria-checked="${x.key === cur.key}" class="smi${x.stale ? ' stale' : ''}" data-target="${esc(x.key)}"><span class="ell">${esc(x.text)}</span>${x.stale ? '<i>may have ended</i>' : ''}</button>`).join('')}</div></div>`).join('')}</div>`;
}
// ── attachments (both rooms): one button for a file, a voice note or a drawing; paste or drop into the box; a picture
// or a drawing can be marked up; every attachment can be renamed so the owner can refer to it by name ──
const ATT_IC = {
  audio: '<svg viewBox="0 0 16 16"><rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  drawing: '<svg viewBox="0 0 16 16"><path d="m10.5 2.5 3 3-7.5 7.5H3v-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="m9 4 3 3" stroke="currentColor" stroke-width="1.3"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 1.5h5.5L13 5v9.5H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.5 1.5V5H13" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  clip: '<svg viewBox="0 0 20 20"><path d="M13.5 6.5 7.8 12.2a1.8 1.8 0 0 0 2.5 2.5l6-6a3.5 3.5 0 0 0-5-5l-6.3 6.3a5.2 5.2 0 0 0 7.4 7.4l5-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  mark: '<svg viewBox="0 0 16 16"><path d="M2.5 13.5h4M10 2.5l3.5 3.5-6.5 6.5H3.5V9z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>',
};
function attChip(a, i) {
  const name = ui.renaming === i
    ? `<input class="attname" id="attName" data-attname="${i}" value="${esc(a.name)}" aria-label="Name of the attachment" spellcheck="false" name="search-attname" ${NOFILL}>`
    : `<button class="attn" data-rename="${i}" title="Rename: refer to it by this name">${esc(a.name)}</button>`;
  const thumb = a.img ? `<img src="${a.img}" alt="">` : `<span class="atic">${ATT_IC[a.kind] ?? ATT_IC.file}</span>`;
  const tools = a.kind === 'image' || a.kind === 'drawing' ? `<button class="attb" data-markup="${i}" title="${a.kind === 'drawing' ? 'Edit the drawing' : 'Mark it up: marker, highlight, boxes, arrows, text'}">${ATT_IC.mark}</button>` : '';
  const say = a.kind === 'audio' ? `<span class="attx">${a.stt === 'busy' ? 'writing it out...' : a.transcript ? `"${esc(a.transcript.length > 90 ? `${a.transcript.slice(0, 90)}...` : a.transcript)}"` : a.stt === 'none' ? 'no transcript on this Mac' : a.stt === 'error' ? 'could not write it out' : ''}</span>` : '';
  return `<span class="att${a.path ? '' : ' busy'}" data-k="${esc(a.kind)}">${thumb}${name}${say}${tools}<button class="attb" data-unattach="${i}" aria-label="Remove" title="Remove">x</button></span>`;
}
function recBar() {
  const r = ui.rec;
  if (!r) return '';
  const t = Math.floor((Date.now() - r.at) / 1000);
  return `<div class="recbar"><i class="recdot"></i><b>Recording</b><span class="mono" id="recT">${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}</span><span class="faint small grow">It is written out on this Mac and sent with your message.</span><button class="idl" data-recstop="cancel">Cancel</button><button class="btn primary sm" data-recstop="keep">Stop and attach</button></div>`;
}
const UP = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 7.5 6 4l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
/** S4: one row: attach, voice note, the box, Send. split = { l, cur } in the Lead room draws the split Send button. */
function composeBox(ph, split = null) {
  const menu = ui.attachMenu ? `<div class="attmenu" role="menu">
      <label role="menuitem">${ATT_IC.file}<span><b>File</b><i>Or paste it, or drop it on the box</i></span><input type="file" id="fileIn" multiple hidden ${DEMO ? 'disabled' : ''}></label>
      <button role="menuitem" data-attnew="drawing">${ATT_IC.drawing}<span><b>Drawing</b><i>Sketch it: shapes, arrows, text</i></span></button></div>` : '';
  // S1c (1.3.2 F146): busy Send is aria-disabled, never disabled: a disabled button gets no mousedown, so the guard
  // below never ran and the browser moved focus to the page body; the press itself is caught in composeSend.
  const off = ui.sendBusy ? ' aria-disabled="true"' : '';
  const send = split
    ? `<div class="split${ui.sendMenu ? ' open' : ''}"><button class="btn primary sp-send" id="sendBtn" type="button"${off}>Send</button><button class="btn primary sp-to" id="sendTo" type="button" aria-haspopup="menu" aria-expanded="${!!ui.sendMenu}" aria-label="Send to ${esc(split.cur.name)}" title="Send to ${esc(split.cur.name)}"><span class="ell">${esc(split.cur.short)}</span>${UP}</button>${ui.sendMenu ? sendMenu(split.l, split.cur) : ''}</div>`
    : `<button class="btn primary" id="sendBtn" type="button"${off}>Send</button>`;
  const mic = `<button class="iconbtn${ui.rec ? ' on' : ''}" id="micBtn" type="button" aria-label="${ui.rec ? 'Stop the voice note and attach it' : 'Voice note'}" title="${window.isSecureContext ? 'Voice note: records from the mic, written out for the agent' : 'Voice note: opens the secure (https) page and records from the mic'}">${ATT_IC.audio}</button>`;
  return `${recBar()}${ui.attach.length ? `<div class="atts">${ui.attach.map(attChip).join('')}</div>` : ''}
      <div class="crow"><div class="attwrap">${menu}<button class="iconbtn${ui.attachMenu ? ' on' : ''}" id="attachBtn" type="button" aria-haspopup="menu" aria-expanded="${ui.attachMenu}" aria-label="Attach" title="Attach a file or a drawing">${ATT_IC.clip}</button></div>${mic}
        <textarea id="chatText" rows="1" name="search-message" ${NOFILL} aria-label="Message" placeholder="${esc(ph)}" ${DEMO ? 'disabled' : ''}></textarea>
        ${send}</div>`;
}
/** S3: the box is as tall as its lines, up to 40% of the visible height (the visual viewport: on a phone with the
 *  keyboard open, of what is left above it), then it scrolls inside with the caret in view. Measured in the same
 *  frame as the change (height auto, then its scrollHeight); a thread at the bottom stays at the bottom. */
function growBox(t = $('#chatText')) {
  if (!t) return;
  const log = $('#chatlog');
  const stick = !!log && log.scrollHeight - log.scrollTop - log.clientHeight < 4;
  const cap = Math.floor((window.visualViewport?.height ?? window.innerHeight) * 0.4);
  const was = t.style.height;
  t.style.height = 'auto';
  const cs = getComputedStyle(t);
  const want = t.scrollHeight + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  const h = Math.min(want, cap);
  t.style.height = `${h}px`;
  t.style.overflowY = want > cap ? 'auto' : 'hidden';
  if (want > cap && t.selectionEnd === t.value.length) t.scrollTop = t.scrollHeight;
  if (stick && was !== t.style.height) log.scrollTop = log.scrollHeight;
}
// S2 (C65): no key sends, in any box. Enter, Shift+Enter, Cmd+Enter and Ctrl+Enter are new lines; Enter while an input
// method composes only ends the composition (the browser's own). In a one-line answer field Enter does nothing; only
// the field's own button sends. Replaces the 1.2.1 key rule (Enter sent on a desktop, Cmd/Ctrl+Enter everywhere).
const ONE_LINE = '[data-other], .lm-why';
const kindOf = (f) => (/^audio\//.test(f.type) || /\.(webm|ogg|oga|m4a|mp3|wav|aac|opus)$/i.test(f.name) && !/^video\//.test(f.type) ? 'audio' : /^image\//.test(f.type) ? 'image' : 'file');
const blobUrl = (b) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
async function renameUpload(a) {
  if (!a.path || a.name === a.uploaded) return true;
  const q = await fetch(`${BASE}/api/upload/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: a.path, name: a.name }) }).catch(() => null);
  const k = await q?.json().catch(() => ({}));
  if (!q?.ok) { toast(`${a.name}: ${k?.error ?? 'rename failed'}`); a.name = a.uploaded; return false; }
  a.path = k.path;
  a.name = a.uploaded = k.path.split('/').pop().replace(/^\d{13}-/, '');
  return true;
}
/** Uploads one attachment (again, after a mark-up); a voice note comes back written out. */
async function upload(a, blob) {
  a.path = null;
  if (a.kind === 'audio') a.stt = 'busy';
  render();
  const q = await fetch(`${BASE}/api/upload?name=${encodeURIComponent(a.name)}`, { method: 'POST', body: blob }).catch(() => null);
  const k = await q?.json().catch(() => ({}));
  if (!q) { a.offline = true; if (a.kind === 'audio') a.stt = 'none'; return render(); } // no engine: it goes up with the message, from the outbox
  if (!q.ok) { ui.attach = ui.attach.filter((x) => x !== a); toast(`${a.name}: ${k?.error ?? 'upload failed'}`); return render(); }
  a.path = k.path;
  a.uploaded = k.path.split('/').pop().replace(/^\d{13}-/, '');
  if (a.kind === 'audio') { a.transcript = k.transcript ?? null; a.stt = k.transcript ? 'done' : k.sttError ? 'error' : 'none'; }
  if (a.name !== a.uploaded) await renameUpload(a); // renamed while it uploaded
  render();
}
/** The message text plus what the agent cannot see: what each voice note says. */
function withTranscripts(v) {
  const notes = ui.attach.filter((a) => a.kind === 'audio' && a.transcript);
  return notes.length ? `${v}${v ? '\n\n' : ''}${notes.map((a) => `Voice note \`${a.name}\`: "${a.transcript}"`).join('\n')}` : v;
}
/** S1c: after every press of Send focus is in the box, also a press that sends nothing (an empty box after a double
 *  click or a burst once left it on Send, 1.3.1 F139); on a phone the keyboard stays open. */
function boxFocus(v) {
  const n = $('#chatText');
  const a = document.activeElement;
  if (n && a !== n && (!a || a === document.body || a.id === 'sendBtn')) n.focus({ preventScroll: true }); // never taken from another control the owner went to
  return v;
}
/** S1 (C65): one press of Send makes one message. Send is off from the press until the engine has the message or it
 *  turns into "Waiting to send" (3 s with no answer, the 1.2.1 X6 timeout): a double click, a double tap or five
 *  presses in a second make one. The box empties at the press and keeps the focus. ui.sendBusy is in the html (the
 *  button's aria-disabled), so a redraw in between cannot turn Send back on. Both composers: the Lead room and R&D,
 *  Main agent and Setup threads. */
async function composeSend() {
  if (DEMO) return cmd();
  if (ui.sendBusy) return boxFocus(false);
  const box = $('#chatText');
  if (!box) return false;
  if (ui.rec) { if (!ui.rec.send) { ui.rec.keep = true; ui.rec.send = true; ui.rec.rec.stop(); } return boxFocus(false); } // stopped, then sent with the text
  const v = box.value.trim() || ui.attach.filter((a) => a.kind !== 'audio' || !a.transcript).map((a) => `\`${a.name}\``).join(', ');
  if (!v && !ui.attach.length) return boxFocus(false); // an empty box and no files: nothing
  if (ui.attach.some((a) => (!a.path && !a.offline) || a.stt === 'busy')) { toast('Wait, an attachment is still uploading.'); return boxFocus(false); }
  const files = ui.attach.filter((a) => a.path).map((a) => a.path);
  const later = ui.attach.filter((a) => !a.path).map((a) => ({ name: a.name, blob: a.file })); // attached offline: uploaded from the outbox
  const thread = ui.route[0] === 'rnd' || SETUP();
  const cur = thread ? rndCur() : null;
  if (thread && ui.offline && !cur && !SETUP()) { toast(NEEDS); return boxFocus(false); } // a new thread needs the engine; the text stays
  const t = thread ? null : sendTarget(undefined, true);
  if (t && ui.shownTarget && t.key !== ui.shownTarget) { // the agent shown on Send left: say where it would go, send on the next press
    toast(`${goneText(ui.shownTarget)} Press Send again to send this to ${t.name}.`, 3000);
    ui.shownTarget = t.key;
    render();
    return boxFocus(false);
  }
  const text = withTranscripts(v);
  // I2: { text, files, kind, to? }; to only for an agent the payload names (the room, openRequests)
  const [name, args] = thread
    ? ['rnd.send', { session: cur?.id, ...(SETUP() && !cur ? { setup: true } : {}), text, attachments: files }]
    : ['chat.send', { text, kind: t.kind ?? 'feature', attachments: files, ...(t.to ? { to: t.to } : {}) }];
  ui.sendBusy = true;
  render();
  let item = null;
  // S1e: the outbox could not keep it (storage full, a private window): say so; the text and files stay, Send is on
  // again, nothing is sent. Same words as the form's (1.3.1 F130: it was silent).
  try { item = await post(name, args, later); } catch { item = null; toast('Could not keep the message on this device. Try again.', 3000); }
  if (!item) { ui.sendBusy = false; render(); return boxFocus(false); }
  box.value = '';
  ui.attach = [];
  if (thread && !cur && !SETUP()) ui.route = ['rnd', 'new'];
  if (ui.offline) toast('Saved on this device: it goes out when the engine is back.');
  const log = $('#chatlog');
  render();
  const n = $('#chatText');
  growBox(n);
  if (log) log.scrollTop = log.scrollHeight;
  n?.focus({ preventScroll: true });
  const id = item.id ?? item.cid;
  // The engine has it, refused it, or it waits: Send comes back on. Waiting, background sync takes it from here
  // (asked only then, so the service worker never sends it beside this page's own flush).
  const out = id && OB?.whenSent ? await OB.whenSent(id, 3000) : 'sent';
  if (out === 'waiting') OB?.wake?.();
  ui.sendBusy = false;
  await outboxLoad();
  render();
  return boxFocus(true);
}
// The drawing and mark-up editor (web/draw.html in a frame over the page).
function openDraw(job, done) {
  if (DEMO) return cmd();
  closeDraw();
  const box = document.createElement('div');
  box.className = 'drawbox';
  box.innerHTML = '<iframe title="Draw" src="draw.html"></iframe>';
  document.body.append(box);
  ui.draw = { box, job, done };
}
function closeDraw() { ui.draw?.box.remove(); ui.draw = null; }
window.addEventListener('message', async (e) => {
  const d = ui.draw;
  if (!d || e.origin !== location.origin || e.source !== d.box.querySelector('iframe').contentWindow) return;
  if (e.data?.type === 'ready') d.box.querySelector('iframe').contentWindow.postMessage({ type: 'open', ...d.job }, location.origin);
  if (e.data?.type === 'cancel') closeDraw();
  if (e.data?.type === 'save') { closeDraw(); d.done(e.data); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.draw) closeDraw(); });
/** the owner names an attachment: the kind of file (its extension) stays. */
async function commitRename(el, keep = true) {
  const i = Number(el.dataset.attname);
  const a = ui.attach[i];
  ui.renaming = null;
  if (a && keep) {
    const ext = (a.name.match(/\.\w+$/) ?? [''])[0];
    let n = el.value.trim().replace(/[^A-Za-z0-9._ -]/g, '').replace(/\s+/g, '-');
    if (n && !n.toLowerCase().endsWith(ext.toLowerCase())) n += ext;
    if (n && n !== a.name) { a.name = n; if (a.path) await renameUpload(a); }
  }
  render();
}
document.addEventListener('keydown', (e) => {
  if (!e.target.dataset?.attname) return;
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Escape') { e.target.dataset.cancel = '1'; e.target.blur(); }
});
document.addEventListener('focusout', (e) => { if (e.target.dataset?.attname && ui.renaming != null) commitRename(e.target, !e.target.dataset.cancel); });
document.addEventListener('keydown', (e) => {
  if (!e.target.dataset?.threadname) return;
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Escape') { e.target.dataset.cancel = '1'; e.target.blur(); }
});
document.addEventListener('focusout', async (e) => {
  const el = e.target;
  if (!el.dataset?.threadname || ui.renamingThread !== el.dataset.threadname) return;
  ui.renamingThread = null;
  const v = el.value.trim();
  const x = S().rnd.sessions.find((y) => y.id === el.dataset.threadname);
  if (!el.dataset.cancel && v && x && v !== x.title) { x.title = v; await cmd('rnd.rename', { session: x.id, title: v }); }
  render();
});
async function newDrawing() {
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  openDraw({ name: `drawing-${stamp}.png` }, (r) => {
    const a = { name: r.name, kind: 'drawing', img: URL.createObjectURL(r.png), file: r.png, scene: r.scene };
    ui.attach.push(a);
    upload(a, r.png);
  });
}
async function markUp(i) {
  const a = ui.attach[i];
  if (!a?.file) return;
  const job = a.scene ? { name: a.name, scene: a.scene } : { name: a.name.replace(/\.\w+$/, '') + '.png', image: await blobUrl(a.file) };
  openDraw(job, async (r) => {
    a.kind = a.kind === 'image' ? 'image' : 'drawing';
    a.img = URL.createObjectURL(r.png);
    a.file = r.png;
    a.scene = r.scene;
    a.name = r.name;
    await upload(a, r.png); // the marked-up picture is sent instead of the plain one
  });
}
// A voice note: recorded here when the page is allowed the microphone (https or localhost), else the phone's recorder.
// Arrived from the http page to record (startRec): put the typed text back, then start the mic.
function resumeRec() {
  const q = new URLSearchParams(location.search);
  if (!q.has('rec')) return;
  history.replaceState(null, '', location.pathname + location.hash);
  setTimeout(() => {
    const box = $('#chatText');
    if (box && q.get('draft')) { box.value = q.get('draft'); growBox(box); }
    if (box) startRec();
  }, 300);
}
/** A voice note ends: kept (Stop and attach, or Send pressed while it records) it is attached and uploaded; with
 *  Send it then goes out with the text, once (S1). */
function recStopped(r, rec, chunks) {
  if (!r) return;
  clearInterval(r.tick);
  r.stream.getTracks().forEach((t) => t.stop());
  ui.rec = null;
  if (!r.keep || !chunks.length) { render(); return r.send ? composeSend() : null; } // nothing recorded: the text still goes
  const ext = (rec.mimeType || 'audio/webm').includes('mp4') ? 'm4a' : 'webm';
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
  const a = { name: `voice-${stamp}.${ext}`, kind: 'audio', img: null, file: blob };
  ui.attach.push(a);
  return upload(a, blob).then(() => (r.send ? composeSend() : null));
}
async function startRec() {
  if (DEMO) return cmd();
  // A browser gives the mic only to a secure page. On http (the tailnet address) the same page is open on
  // https (lib/tls.mjs): go there with what is typed, and the recording starts at once.
  if (!window.isSecureContext) {
    const port = data?.config?.httpsPort;
    if (!port) return toast('The microphone needs https, and https is off in orch (httpsPort).');
    const q = new URLSearchParams({ rec: '1' });
    const draft = $('#chatText')?.value ?? '';
    if (draft) q.set('draft', draft.slice(0, 4000));
    if (ui.attach.length) toast('Opening the secure page for the microphone. Attach the files again there.');
    location.href = `https://${location.hostname}:${port}${location.pathname}?${q}${location.hash}`;
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('This browser cannot record from the microphone.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('The microphone is blocked for this page: allow it in the address bar, then tap Voice note again.'); }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  ui.rec = { rec, stream, chunks, at: Date.now(), keep: false, tick: setInterval(() => { const el = $('#recT'); if (el && ui.rec) { const t = Math.floor((Date.now() - ui.rec.at) / 1000); el.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; } }, 500) };
  rec.onstop = () => recStopped(ui.rec, rec, chunks);
  rec.start(500);
  render();
}

function composer() {
  const l = sendTargets(openTalks(), payloadReqs(), !!ui.offline || !!data?.stale);
  const cur = sendTarget(l);
  ui.shownTarget = cur.key; // what the owner sees on Send: a press never sends somewhere else (an agent left meanwhile)
  const ph = DEMO ? 'The demo is read only' : cur.to ? `Write to ${cur.name}` : cur.kind === 'bug' ? 'What went wrong, on which device, after what?' : `What should ${esc(data.project?.name ?? 'the product')} do? Paste a screenshot with Cmd+V.`;
  return `<div class="chatcol">${composeBox(ph, { l, cur })}</div>`;
}
/** Agents at work that belong in this room: the ones that came in, and the ones on no release. */
function atWork() {
  const l = S().agents.filter((a) => a.status === 'running' && (talkOf(a.id) || !a.release));
  return l.map((a) => { const last = logOf(a).filter((x) => x.kind !== 'run').at(-1); return `<a class="tyl" href="${href('a', a.id)}">${avatar(a.role, true)}<i class="typing in"><i></i><i></i><i></i></i><b>${esc(short(a.role, a.id))}</b>${todoNow(a) ? `<span class="tdn">${todoNow(a).d}/${todoNow(a).n}</span><span class="ell">${esc(todoNow(a).cur)}</span>` : `<span class="ell">${esc(last ? shortLine(last) : jobText(a))}</span>`}</a>`; }).join('');
}
// D3: one top bar. What the room's own header said is the first line of the log and scrolls with it.
function chatView() {
  crumbs(['Lead room']);
  ui.immersive = true;
  return tlay(`<div class="chatwrap room main">
    <div class="roomlog"><div class="chatlog" id="chatlog"><div class="chatcol roomhead" id="roomhead" data-own></div><div class="chatcol" id="chatcol" data-own></div><div class="chatcol tys" id="tys" data-own></div></div>${JUMP}</div>
    <div class="composer" id="composer" data-own></div></div>`);
}
// ── R&D: the owner's own agent, in sessions (lib/rnd.mjs) ────────────────────
// Setup open (1.2.7 S5): the one place the page decides it. While open the Setup Agent stands in the Lead room's place.
// The engine says it in the payload's setupOpen (from state.setup.done alone, saved with the payload for offline). An
// older lib/ sends none: then the 1.2.6 guess (no release, no roadmap, setup not done), so no project switches to the
// Setup Agent before the restart (W1).
const fresh = () => !HOME && !DEMO && (typeof data.setupOpen === 'boolean' ? data.setupOpen : !S().releases?.length && !S().roadmap?.n && !S().roadmap?.set_at && !S().setup?.done);
const setupSession = () => (S().rnd?.sessions ?? []).find((x) => x.role === 'setup' && !x.deleting) ?? null;
const SETUP = () => ui.route[0] === 'setup';
const rndSessions = () => [...(S().rnd?.sessions ?? [])].filter((x) => !x.deleting && x.role !== 'setup').sort((a, b) => b.updated_at.localeCompare(a.updated_at));
/** The session on screen: the one in the address, none for a new one, else the latest. */
function rndCur() {
  if (SETUP()) return setupSession();
  const b = ui.route[1];
  if (b === 'new') return null;
  return (b && S().rnd?.sessions.find((s) => s.id === b)) || (!b ? rndSessions()[0] ?? null : null);
}
function rndView() {
  const cur = rndCur();
  crumbs([agentName(), SETUP() ? null : '#/rnd'], ...(SETUP() ? [] : [[esc(cur?.title ?? 'New thread')]]));
  ui.immersive = true;
  return tlay(`<div class="chatwrap room main rnd">
    <div class="roomlog"><div class="chatlog" id="chatlog"><div class="chatcol roomhead" id="rndhead" data-own></div><div class="chatcol" id="rndcol" data-own></div><div class="chatcol tys" id="rndtys" data-own></div></div>${JUMP}</div>
    <div class="composer" id="composer" data-own></div></div>`);
}
const AGV = () => (HOME ? 'main' : 'rnd'); // the avatar of this scope's own agent
// G4: a Lead room message the engine refused while setup is open (queued offline, sent when orch came back) shows in
// the Setup Agent's place too, since #/chat opens #/setup then: its text, the refusal and Discard, never lost from view.
const setupRefused = () => (SETUP() ? waiting((x) => obKind(x) === 'chat.send' && obBad(x)).flatMap((x) => [[`obh:${obId(x)}`, '<div class="sys">To the Lead room · refused</div>'], [`ob:${obId(x)}`, pendingBubble(x)]]) : []);
function rndItems(s) {
  const mine = [...waiting((x) => x.name === 'rnd.send' && (s ? x.args.session === s.id : !x.args.session)).map((x) => [`ob:${x.cid}`, pendingBubble(x)]), ...setupRefused()];
  if (!s) return mine;
  const msgs = s.messages.map((m) => ({ at: m.at, row: [m.id, m.from === 'sys' ? `<div class="sys">${esc(m.text)}<span class="faint">${clock(m.at)}</span></div>`
    : isMe(m.from) ? `<div class="bub me"><div class="bb"><div class="bt">${esc(m.text)}</div>${fileChips(attsOf(m), m.id)}<div class="bm">You · ${clock(m.at)}${m.sent ? '' : ` · <span class="hot">waits for ${agentName()}</span>`}</div></div></div>`
      : `<div class="bub ag" style="--c:var(--p-rnd)">${avatar(AGV())}<div class="bb"><div class="rname">${agentName()} <span class="mono faint">${esc(s.id)}</span></div><div class="bt" data-say="d-${esc(s.id)}-${esc(m.id)}">${mdx(m.text)}</div>${fileChips(msgFiles(m), m.id)}<div class="bm">${sayBtn(`d-${esc(s.id)}-${esc(m.id)}`)}${clock(m.at)}</div></div></div>`, !isMe(m.from) && m.from !== 'sys'] }));
  // R2: the approval cards of this thread's R&D messages, in time order among its messages
  const all = [...msgs, ...leadCards(s).map((c) => ({ ...c, row: [...c.row, true] }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return [...all.map((x) => x.row), ...mine];
}
/** R4: an approved R&D message in the target Lead room: its head line is web/leadmsg.js's; the text is the owner's to act on. */
function rndInBubble(m) {
  const L = window.orchLeadMsg;
  let head = '';
  if (L?.delivered) { try { head = L.delivered(m, leadCtx()); } catch (e) { console.error(e); } }
  if (!head) head = `<span class="tag" data-k="${esc(m.kind)}">${esc(m.kind)}</span> R&amp;D · ${esc(m.via?.name ?? m.via?.project ?? '')}${m.via?.title ? ` / ${esc(m.via.title)}` : ''} · approved by You`;
  return `<div class="bub rndin" style="--c:var(--p-rnd)">${avatar('rnd')}<div class="bb"><div class="rmhead">${head}</div><div class="bt">${esc(m.text)}</div>${fileChips(attsOf(m), m.id)}<div class="bm">${clock(m.at)}</div></div></div>`;
}
// R&D threads on the right, like chat threads: bookmarked ones on top in the owner's order (drag to reorder), then the
// rest by last activity. Each one can be renamed, bookmarked or deleted from its row.
const STAR = (on) => `<svg viewBox="0 0 16 16"><path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>`;
const PEN = '<svg viewBox="0 0 16 16"><path d="m10.5 2.5 3 3-7.5 7.5H3v-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const BIN = '<svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 9h5.8l.6-9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const GRIP = '<svg viewBox="0 0 16 16"><g fill="currentColor"><circle cx="6" cy="4" r="1.1"/><circle cx="10" cy="4" r="1.1"/><circle cx="6" cy="8" r="1.1"/><circle cx="10" cy="8" r="1.1"/><circle cx="6" cy="12" r="1.1"/><circle cx="10" cy="12" r="1.1"/></g></svg>';
// Drag a bookmarked thread by its grip (mouse or finger); the new order is saved when it is dropped.
document.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('[data-grip]');
  if (!g || DEMO) return;
  if (ui.offline) return toast(NEEDS); // the order is kept by the engine
  e.preventDefault();
  const row = g.closest('.trow');
  const box = row.parentElement;
  row.classList.add('dragging');
  ui.dragging = true; // no redraw of the tree under the finger
  const move = (ev) => {
    const others = [...box.children].filter((x) => x !== row);
    const after = others.find((x) => ev.clientY < x.getBoundingClientRect().top + x.offsetHeight / 2);
    box.insertBefore(row, after ?? null);
  };
  const up = async () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    row.classList.remove('dragging');
    ui.dragging = false;
    if (box.classList.contains('pgroup')) { // projects: save the whole order, starred ones first
      const ids = [...document.querySelectorAll('.pgroup > .trow')].map((x) => x.dataset.pid);
      const ps = data.projects ?? [];
      if (ids.join() !== ps.filter((p) => !p.archived).map((p) => p.id).join()) { ids.forEach((id, i) => { const p = ps.find((x) => x.id === id); if (p) p.order = i; }); ps.sort((a, b) => a.order - b.order); await homeCall('project.order', { ids }); }
      $('#side').__m = '';
      return render();
    }
    const ids = [...box.children].map((x) => x.dataset.tid);
    const was = S().rnd.sessions.filter((x) => x.pinned != null).sort((a, b) => a.pinned - b.pinned).map((x) => x.id);
    if (ids.join() !== was.join()) { S().rnd.sessions.forEach((x) => { const k = ids.indexOf(x.id); if (k >= 0) x.pinned = k + 1; }); await cmd('rnd.order', { ids }); }
    $('#side').__m = '';
    render();
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
});
const rndEmpty = () => (SETUP()
  ? `<div class="chatempty">${avatar('rnd')}<h2>Setup Agent</h2>
  <p class="muted">This project has not had a release yet. The Setup Agent gets it ready for the release team, in the repository itself, and asks you before every decision.</p>
  <ol class="steps"><li><b>Branches and a clean start</b><span>It checks the git state, agrees the release branch with you and never throws away uncommitted work.</span></li>
  <li><b>Versions</b><span>It finds the version the product has now and proposes the major, so the first release continues it.</span></li>
  <li><b>Product Knowledge</b><span>It reads the code and writes what the product is today: the base the product owner plans from.</span></li>
  <li><b>Then the Lead Agent</b><span>When it runs <code>jo setup done</code>, the Lead Agent room opens and you send the first feature.</span></li></ol>
  <p class="muted small">Say hi, or tell it what you know about the project.</p></div>`
  : HOME
  ? `<div class="chatempty">${avatar('main')}<h2>Main agent</h2>
  <p class="muted">Your own agent, outside every project. Ask it to set up a project (it checks the folder, reads its CLAUDE.md, picks a logo and makes it), or anything across your projects.</p>
  <ol class="steps"><li><b>One thread per topic</b><span>Each thread keeps its own conversation. Star the ones you come back to; sort the rest into folders.</span></li>
  <li><b>It works through <code>jo project</code></b><span>It makes and changes projects, and reads any project's state; it never works inside a project's release flow.</span></li></ol></div>`
  : `<div class="chatempty">${avatar('rnd')}<h2>R&amp;D</h2>
  <p class="muted">Your own agent, outside the release team. Ask it anything: research, a feature definition, the product vision, a QAQC pass, a prototype. It reads everything; it builds only in its own clone of the repository and never touches the team's work.</p>
  <ol class="steps"><li><b>One thread per topic</b><span>Each thread keeps its own conversation. Start a new one for a new question.</span></li>
  <li><b>It remembers how, not what</b><span>Its memory holds how to do R&amp;D well, never the work of a thread.</span></li></ol></div>`);
/** Draws a composer, the box kept as it was: its text, cursor, focus and its whole inline style (height and overflow,
 *  which growBox sets and put() drops with every attribute the html lacks) and its scroll position. A box at its cap
 *  once lost its inner scroll at any redraw, the dropdown opening or an agent joining (1.3.1 S3a, F127). */
function putComposer(box, html) {
  if (box.__m === html) return;
  const t = $('#chatText');
  const was = t && { v: t.value, on: document.activeElement === t, a: t.selectionStart, b: t.selectionEnd, css: t.style.cssText, top: t.scrollTop };
  put(box, html);
  const n = $('#chatText');
  if (!was || !n) return;
  if (n.value !== was.v) n.value = was.v;
  if (n.style.cssText !== was.css) n.style.cssText = was.css;
  if (was.on && document.activeElement !== n) { n.focus({ preventScroll: true }); n.setSelectionRange(was.a, was.b); }
  if (n.scrollTop !== was.top) n.scrollTop = was.top; // last: setting the caret scrolls it into view
}
function syncRnd() {
  const col = $('#rndcol');
  if (!col) return;
  const log = $('#chatlog');
  const stick = !col.querySelector('.ri') || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const s = rndCur();
  const all = rndSessions();
  put($('#rndhead'), `${avatar(AGV(), true)}<div class="grow rtitle"><b class="ell">${esc(SETUP() ? 'Setup Agent' : s?.title ?? 'New thread')}</b><span class="faint">${s ? `${esc(s.id)}${s.folder ? ` · ${esc(s.folder)}` : ''} · ${usd(s.cost_usd ?? 0)}${s.status === 'running' ? ' · working' : ''}` : HOME ? 'Your own agent, outside every project' : SETUP() ? (S().setup?.done ? 'Setup done: the Lead Agent room is open' : 'Sets the project up before the first release') : 'Your own agent, outside the release team'}</span></div>
    ${s?.status === 'running' ? `<button class="idl" data-rndstop="${esc(s.id)}">Stop</button>` : ''}`);
  void all;
  const items = rndItems(s);
  const fresh = arrivals(`rnd:${ui.room}:${s?.id ?? ''}`, items.filter((x) => x[2]).map((x) => x[0]));
  put(col, items.length ? rows(items, fresh) : rndEmpty());
  put($('#rndtys'), s?.status === 'running' ? `<div class="tyl">${avatar(AGV(), true)}<i class="typing in"><i></i><i></i><i></i></i><b>${agentName()}</b>${todoNow(s) ? `<span class="tdn">${todoNow(s).d}/${todoNow(s).n}</span>` : ''}<span class="ell">${esc(s.activity ?? 'thinking')}</span></div>${s.todo?.length ? `<div class="card rtodo">${todoList(s.todo)}</div>` : ''}` : '');
  const box = $('#composer');
  const who = HOME ? 'the Main agent' : SETUP() ? 'the Setup Agent' : 'R&D';
  const html = `<div class="chatcol">${composeBox(DEMO ? 'The demo is read only' : s ? `Ask ${who}` : `Ask ${who}: a new thread starts with this message`)}</div>`;
  putComposer(box, html);
  if (stick) log.scrollTop = log.scrollHeight;
  syncJump();
}
/** Fills the parts of the main room that changed. A message keeps its element while its text is the same. */
function syncRoom() {
  const col = $('#chatcol');
  if (!col) return;
  const log = $('#chatlog');
  const stick = !col.querySelector('.ri') || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const l = openTalks();
  const inside = [...new Set(['lead', ...l.map((t) => t.role)])];
  put($('#roomhead'), `<div class="stackav">${inside.map((p) => avatar(p, true)).join('')}</div><div class="grow rtitle"><b>Lead agent room</b><span class="faint">${l.length ? `You, the lead, ${l.map((t) => esc(short(t.role, t.agent))).join(', ')}` : 'You and the lead. An agent that needs you comes in here by itself.'}</span></div>${l.map((t) => `<button class="idl" data-endtalk="${esc(t.agent)}" title="${esc(t.topic ?? '')}">End talk with ${esc(t.agent)}</button>`).join('')}`); // the To row held End talk until 1.3.0 (S4)
  const items = chatItems();
  const fresh = arrivals(`room:${ui.room}`, items.filter((x) => x[2]).map((x) => x[0]));
  put(col, items.length ? rows(items, fresh) : chatEmpty());
  put($('#tys'), atWork());
  // the composer: the text, the cursor and the focus stay
  const box = $('#composer');
  const html = composer();
  putComposer(box, html);
  if (stick) log.scrollTop = log.scrollHeight;
  syncJump();
  syncForms();
}
// X8: the empty Lead room names the project's real next release. It once said 5.0.0 in every project.
// D6, M3 (1.4.0), the rule of lib/store.mjs nextMajor: <major>.<next minor>.0 over the releases of the project's major,
// dropped ones included (a dropped number is never used again), and the set-up version (--from) of that major;
// <major>.0.0 when there is none, so major 2 with only 1.x releases gives 2.0.0. No major given: the releases' highest.
function nextVersion(major, releases, from = null) {
  const all = (releases ?? []).map((r) => r.id).filter((v) => /^\d+\.\d+\.\d+$/.test(v ?? '')).map(ver);
  const M = major != null && major !== '' && Number.isInteger(Number(major)) ? Number(major) : all.length ? Math.max(...all.map((v) => v[0])) : 1;
  const vs = all.filter((v) => v[0] === M);
  if (/^\d+\.\d+\.\d+$/.test(from ?? '') && ver(from)[0] === M) vs.push(ver(from));
  return vs.length ? `${M}.${Math.max(...vs.map((v) => v[1])) + 1}.0` : `${M}.0.0`;
}
const emptyRoomLine = (next) => `Nothing here yet. Write what you want; release ${next} starts from it.`;
const chatEmpty = () => `<div class="chatempty">${avatar('lead')}<h2>Lead room</h2>
  <p class="muted">${esc(emptyRoomLine(nextVersion(projMajor(), S().releases, S().setup?.from)))}</p>
  <ol class="steps"><li><b>Write a feature or a bug</b><span>The lead passes it to the product owner (a feature) or QAQC (a bug). The lead is a script, not an AI.</span></li>
  <li><b>Answer the questions</b><span>An agent that needs you comes in here, with a video and one form.</span></li>
  <li><b>Start the engine</b><span>Nothing runs until you press Start engine in Settings.</span></li></ol></div>`;

// ── the projects (home): every project as a card; open one, make one, change one ──
/** A command for the main scope, from any page (a project's settings are kept at home). */
async function homeCall(name, args) {
  if (DEMO) { toast('This is the demo: nothing changes here.'); return null; }
  let r;
  try { r = await fetch('/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); }
  catch { toast('The engine is not answering.'); return null; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { toast(refusalText(body)); return null; }
  return body.result;
}
function projectState(p) {
  if (p.archived) return ['archived', 'Archived'];
  if (!p.enabled) return ['off', 'Disabled'];
  if (p.error) return ['bad', 'Engine error'];
  if (p.paused) return ['idle', 'Paused'];
  if (p.stopped) return ['idle', 'Roadmap done'];
  return p.running ? ['ok', `${p.running} agent${p.running > 1 ? 's' : ''} working`] : ['ok', 'Running'];
}
/** The waiting line of a home card: "1 R&D message waits" when R&D messages are the only kind (R2), else "N waiting for you". */
function waitLine(p) {
  const w = p.waiting ?? p.asks ?? 0;
  if (!w) return '';
  const lw = p.lead_waiting ?? 0;
  if (lw && lw === w) return `${lw} R&amp;D message${lw === 1 ? ' waits' : 's wait'}`;
  return `${w} waiting for you`;
}
// N6: home's project list in the switcher's split: "Starred", a divider "Others", the rest; each card has the badge.
// The second pill: "needs setup" while setup is open wins over the release (1.2.9 H1, F155), then the release.
function projectsView() {
  crumbs(['Projects']);
  const all = data.projects ?? [];
  const live = all.filter((p) => !p.archived);
  const arch = all.filter((p) => p.archived);
  const asOf = ui.offline ? data.now : null;
  const card = (p) => {
    const [cls, txt] = projectState(p);
    const wl = waitLine(p);
    return `<div class="pcard${p.archived ? ' arch' : ''}" data-key="pc:${esc(p.id)}" style="--pc:${esc(p.color ?? 'var(--accent)')}">
      <a class="pmain" href="${p.archived ? `#/projects/${encodeURIComponent(p.id)}/edit` : `/p/${encodeURIComponent(p.id)}/`}">
        <div class="row gap12">${logoBadge(p, 'lg', p.archived ? null : badgeState(homeCounts(p)), { key: `pc:${p.id}`, asOf })}<div class="grow"><h3 class="ell">${esc(p.name)}</h3><div class="mono faint small ell" title="${esc(p.repo)}">${esc(p.repo)}</div></div></div>
        ${p.desc ? `<p class="pdesc">${esc(p.desc)}</p>` : ''}
        <div class="row gap8 wrap pmeta"><span class="pill"><span class="dot ${cls}"></span>${esc(txt)}</span>${p.setup ? '<span class="pill">needs setup</span>' : p.release && p.release.stage !== 'dropped' ? `<span class="pill"><span class="v">${esc(p.release.id)}</span> ${stageChip(p.release.stage)}</span>` : '<span class="pill faint">no release yet</span>'}${wl ? `<span class="pill hot">${wl}</span>` : ''}${p.rnd_running ? `<span class="pill">R&amp;D working</span>` : ''}${p.cost_usd ? `<span class="pill faint">${usd(p.cost_usd)}</span>` : ''}</div>
      </a>
      <div class="pacts"><a class="btn sm" href="#/projects/${encodeURIComponent(p.id)}/edit">Edit</a>${p.archived ? '' : `<a class="btn sm primary" href="/p/${encodeURIComponent(p.id)}/">Open</a>`}</div>
    </div>`;
  };
  const st = live.filter((p) => p.starred);
  const rest = live.filter((p) => !p.starred);
  const add = `<a class="pcard pnew" href="#/projects/new"><span class="pplus">${PLUS}</span><b>New project</b><span class="muted small">A folder on this machine: its agents work in it. Or ask the Main agent to set one up.</span></a>`;
  const parts = st.length
    ? `<h2 class="plabel">Starred</h2><div class="pgrid">${st.map(card).join('')}${rest.length ? '' : add}</div>${rest.length ? `<div class="pdiv"><span>Others</span></div><div class="pgrid">${rest.map(card).join('')}${add}</div>` : ''}`
    : `<div class="pgrid">${rest.map(card).join('')}${add}</div>`;
  return `<div class="page projects">
    <div class="rhead"><div class="row gap12"><div class="grow"><h1 class="tight">Projects</h1><span class="muted">Each project has its own release team, Product Knowledge and Persona Memory. Open one to work in it.</span></div><a class="btn primary" href="#/projects/new">+ New project</a></div></div>
    ${parts}
    ${arch.length ? `<h2 class="sub2">Archived</h2><div class="pgrid">${arch.map(card).join('')}</div>` : ''}
  </div>`;
}
// ── N5: project Settings opens with the Engine: its state, Pause / Start, the agents running now ──
/** The state line, from the same source as the badge (ownCounts). */
function engineLine(c) {
  if (c.setup) return 'Setting up';
  if (c.enabled === false) return 'Off';
  if (c.paused) return c.finishing > 0 ? `Pausing · ${c.finishing} finishing` : 'Paused';
  return c.running > 0 ? `Running · ${c.running} agent${c.running === 1 ? '' : 's'}` : 'Running · no agent working';
}
/** The button: Pause engine while it runs, Start engine when paused or off, Pausing... until the state changes. */
function engineButton(c, { offline = false, pausing = false } = {}) {
  const stopped = c.paused || c.enabled === false;
  const label = pausing && !stopped ? 'Pausing...' : stopped ? 'Start engine' : 'Pause engine';
  const off = offline || (pausing && !stopped);
  return `<button class="btn${stopped ? ' primary' : ''}" data-engine="${stopped ? 'start' : 'pause'}"${off ? ' disabled' : ''}${offline ? ` title="${NEEDS}"` : ''}>${label}</button>${offline ? `<span class="needs">${NEEDS}</span>` : ''}`;
}
/** One running agent: persona and id, what it works on, minutes running, its current tool call; opens its session. */
function engineAgent(a) {
  const r = a.release && rel(a.release);
  const t = a.task && r?.tasks.find((x) => x.id === a.task);
  const asp = a.aspect && r?.qaqcPlan?.find((x) => x.id === a.aspect);
  const on = a.status === 'waiting' ? 'waiting for you in the room' : t ? `${t.id} ${t.title}` : asp ? asp.title : talkOf(a.id) ? 'Lead room' : jobText(a);
  const since = Date.parse(a.started_at);
  const min = Number.isFinite(since) ? Math.max(0, Math.floor((now() - since) / 60000)) : null;
  const tool = logOf(a).filter((x) => x.kind === 'tool').at(-1);
  return `<a class="earow" data-key="ea:${esc(a.id)}" href="${href('a', a.id)}">${avatar(a.role, true)}<span class="grow ell"><b>${esc(ONE[a.role] ?? pname(a.role))} ${esc(a.id)}</b> · ${esc(on)}${min == null ? '' : ` · ${min} min`}${tool ? ` · <span class="faint">${esc(shortLine(tool))}</span>` : ''}</span></a>`;
}
function engineSection() {
  const c = ownCounts();
  if (ui.pausing && (c.paused || Date.now() - ui.pausing > 15000)) ui.pausing = 0;
  const live = running(); // E3: the rows are what the line counts
  return `<section class="card engine" data-key="engine"><div class="row gap12 wrap"><h3 class="h tight">Engine</h3><span class="estate" id="estate">${esc(engineLine(c))}</span><span class="grow"></span>${engineButton(c, { offline: !!ui.offline, pausing: !!ui.pausing })}</div>
    <div class="ealist">${live.length ? live.map(engineAgent).join('') : '<p class="faint small tight">No agent is running.</p>'}</div></section>`;
}
const ORCH_WIDE = 'Model, voice, bell and the other orch-wide settings are in orch Settings';
const orchWideLine = () => `<p class="orchline faint small">${ORCH_WIDE}: <a href="/#/settings">open orch Settings</a></p>`;
// A project keeps only these; model, team size, voice and bell are orch-wide (home Settings).
const SETTINGS = [
  ['major', 'Major version', 'number', 'N1 of every release: N1.0.0, N1.1.0, ... (fixed once a release exists)'],
  ['ship', 'Ship command', 'text', 'Runs after an achieved release is tagged (JO_VERSION, JO_TAG, JO_SHA); "false" = tag only'],
  ['knowledge', 'Product Knowledge folder', 'text', 'In the repository; default knowledge'],
];
const ORCH_LINE = 'Model, team size, voice and bell are set for all projects in orch Settings.';
function projectForm(p, id = null, inProject = false) {
  if (id && !p) return empty(`No project ${esc(id)}.`);
  crumbs(...(inProject ? [['Project settings']] : [['Projects', '#/projects'], [p ? esc(p.name) : 'New project']]));
  const key = p?.id ?? 'new';
  if (ui.pform?.key !== key) ui.pform = { key, logo: null, logoPreview: null };
  const f = ui.pform;
  const st = p?.settings ?? {};
  const v = (x) => esc(x ?? '');
  const hasRelease = inProject ? S().releases.length > 0 : (p?.releases ?? 0) > 0;
  const pc = f.color ?? p?.color; // D4: the colour picked and not saved yet
  const logoNow = f.logoPreview ? `<img class="plogo lg" src="${f.logoPreview}" alt="">` : f.logo === '' ? plogo({ ...p, name: p?.name ?? '?', logo: null, color: pc }, 'lg') : plogo({ ...(p ?? { name: '?' }), color: pc }, 'lg');
  return `<div class="page pform">
    <div class="rhead"><div><h1 class="tight">${p ? `${esc(p.name)} · Settings` : 'New project'}</h1><span class="muted">${p ? 'Changes apply on the engine\'s next tick.' : 'Its agents work in the folder you name. The engine starts paused: press Start in its Settings.'}</span></div></div>
    ${inProject ? engineSection() : ''}
    <div class="card form">
${inProject ? '' : `      <label class="fl"><span>Name</span><input id="pf-name" value="${v(p?.name)}" placeholder="My product" maxlength="60" name="search-pname" ${NOFILL}></label>
      <label class="fl"><span>Repository folder</span><input id="pf-repo" class="mono" value="${v(p?.repo)}" placeholder="/Users/you/Dev/my-product" spellcheck="false" name="search-prepo" ${NOFILL}><small class="faint">An absolute path on this machine. Agents read and build here; the lead commits each release here.</small></label>
      <label class="fl"><span>Description</span><textarea id="pf-desc" rows="3" placeholder="What the product is, in a line or two" name="search-pdesc" ${NOFILL}>${v(p?.desc)}</textarea></label>
      <div class="fl"><span>Logo</span><div class="row gap12 logorow">${logoNow}<input id="pf-logotext" value="${v(f.logo == null ? p?.logo?.text : (f.logoPreview ? '' : f.logo))}" placeholder="emoji or 2 letters" maxlength="4" style="width:9em" name="search-plogo" ${NOFILL}><button type="button" class="btn sm" data-plogopick="1">Upload picture</button><input type="file" id="pf-logofile" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden>${p?.logo || f.logoPreview ? '<button class="btn sm" data-pclearlogo="1">Remove</button>' : ''}<label class="row gap8"><span class="faint small">Colour</span><input type="color" id="pf-color" value="${v(f.color ?? p?.color ?? accentHex())}"></label></div></div>
`}      <details class="fl"${p ? ' open' : ''}><summary>Release settings</summary>
        <div class="fgrid">${SETTINGS.map(([k, label, type, tip]) => { if (k === 'major' && inProject && hasRelease && data?.releaseDrop) return majorField(st, tip.replace(/ \(fixed[^)]*\)$/, '')) + qaqcSection(); const fixed = k === 'major' && hasRelease; const after = k === 'major' && inProject ? qaqcSection() : k === 'ship' && !inProject ? qaqcFields(p) : ''; return `<label class="fl"><span>${label}${fixed ? ' <span class="chip">fixed</span>' : ''}</span><input id="pf-s-${k}" type="${type}" value="${v(st[k])}" placeholder="default" title="${esc(tip)}"${fixed ? ' disabled' : ''} name="search-ps-${k}" ${NOFILL}><small class="faint">${esc(tip)}</small></label>${after}`; }).join('')}
        <label class="fl chk"><input type="checkbox" id="pf-s-commit"${st.commit === false ? '' : ' checked'}><span>Commit: the lead commits each release (only its own paths)</span></label>
        ${inProject ? '' : `<p class="orchline faint small">${ORCH_LINE} <a href="/#/settings">Open orch Settings</a></p>`}
        ${p && !inProject ? `<label class="fl chk"><input type="checkbox" id="pf-enabled"${p.enabled ? ' checked' : ''}><span>Enabled (off: no agent starts; running ones finish)</span></label>` : ''}</div>
      </details>
      <div class="row gap8 factions"><button class="btn primary" data-psave="${v(p?.id ?? '')}"${ui.offline ? ` disabled title="${NEEDS}"` : ''}>${p ? 'Save' : 'Create project'}</button>${ui.offline ? `<span class="needs">${NEEDS}</span>` : ''}${p ? `<button class="btn" data-parchive="${v(p.id)}">${p.archived ? 'Bring back' : 'Archive'}</button>${p.archived ? `<button class="btn danger" data-pdelete="${v(p.id)}">Delete</button>` : ''}` : ''}<span class="grow"></span>${p && !p.archived && !inProject ? `<a class="btn" href="/p/${encodeURIComponent(p.id)}/">Open</a>` : ''}</div>
    </div>${inProject ? orchWideLine() : ''}</div>`;
}
async function saveProject(btn) {
  const val = (id) => document.getElementById(id)?.value.trim() ?? '';
  const settings = {};
  for (const [k] of SETTINGS) { const el = document.getElementById(`pf-s-${k}`); if (el && !el.disabled && !el.readOnly) settings[k] = el.value.trim(); }
  settings.commit = !!document.getElementById('pf-s-commit')?.checked;
  const f = ui.pform ?? {};
  const typed = val('pf-logotext');
  const logo = f.logo && f.logoPreview ? f.logo : f.logo === '' && !typed ? '' : typed || undefined;
  const inProject = !document.getElementById('pf-name'); // a project's own Settings page: the release settings only
  if (!inProject) Object.assign(settings, qaqcFormSettings((data.projects ?? []).find((x) => x.id === btn.dataset.psave) ?? null)); // 1.7.0 P1: only what changed
  const args = inProject ? { settings } : { name: val('pf-name'), repo: val('pf-repo'), desc: val('pf-desc'), color: val('pf-color'), settings, ...(logo !== undefined ? { logo } : {}) };
  if (!inProject && (!args.name || !args.repo)) return toast('A name and a repository folder, first.');
  const id = btn.dataset.psave;
  if (id) { const en = document.getElementById('pf-enabled'); if (en) args.enabled = en.checked; }
  // M4: a new major on a project with a release. Sent only when it differs (M798 4); not higher: the page's own
  // refusal-3 text, no confirm; higher: the confirm sends it with the rest (one call, all or nothing).
  if (inProject && data?.releaseDrop && S().releases.length && 'major' in settings) {
    const m = projMajor() ?? 1;
    const raw = settings.major;
    majorErr('');
    if (raw === String(m)) delete settings.major;
    else if (MAJOR_RE.test(raw) && Number(raw) <= m) return majorErr(majorNotHigher(raw, m));
    else if (MAJOR_RE.test(raw)) { settings.major = Number(raw); return openMajor(Number(raw), { id, ...args }); }
  }
  btn.disabled = true;
  let r;
  if (inProject && data?.releaseDrop && S().releases.length && 'major' in settings) { // a non-number: the engine's refusal under the field
    r = await homeStrict('project.update', { id, ...args }).catch((err) => { majorErr(err?.error ?? 'Failed'); return null; });
  } else r = await homeCall(id ? 'project.update' : 'project.create', id ? { id, ...args } : args);
  btn.disabled = false;
  if (!r) return;
  ui.pform = null;
  toast(id ? 'Saved.' : `${r.name} is made. Its engine starts paused.`);
  if (HOME) location.hash = id ? '#/projects' : '#/projects';
  else render();
}
// D4 (1.2.2): the swatch follows the Colour control as it moves, before Save; the form keeps the colour until it is
// left (readHash drops it), so a redraw shows the picked colour and a form opened again shows the stored one (F114).
function pfColor(input) {
  if (!ui.pform) return;
  ui.pform.color = input.value;
  const sw = input.closest('.logorow')?.querySelector('span.plogo');
  if (sw && sw.style.getPropertyValue('--pc') !== input.value) sw.style.setProperty('--pc', input.value);
}
document.addEventListener('input', (e) => { if (e.target.id === 'pf-color') pfColor(e.target); });
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'pf-logofile' || !e.target.files?.[0]) return;
  if (ui.offline) { e.target.value = ''; return toast(NEEDS); }
  const file = e.target.files[0];
  const r = await fetch(`/api/upload?name=${encodeURIComponent(file.name.replace(/[^A-Za-z0-9._-]/g, '_'))}`, { method: 'POST', body: file }).catch(() => null);
  const j = await r?.json().catch(() => ({}));
  if (!r?.ok) return toast(j?.error ?? 'Upload failed');
  ui.pform = { ...(ui.pform ?? {}), logo: j.path, logoPreview: URL.createObjectURL(file) };
  ui.last.main = '';
  render();
});
// Drag a thread onto a folder (or out of every folder) in the tree.
document.addEventListener('dragstart', (e) => { const r = e.target.closest?.('.thr[draggable]'); if (r) { e.dataTransfer.setData('text/orch-thread', r.dataset.tid); e.dataTransfer.effectAllowed = 'move'; } });
document.addEventListener('dragover', (e) => { const f = e.target.closest?.('[data-folder]'); if (f && [...e.dataTransfer.types].includes('text/orch-thread')) { e.preventDefault(); f.classList.add('dropin'); } });
document.addEventListener('dragleave', (e) => e.target.closest?.('[data-folder]')?.classList.remove('dropin'));
document.addEventListener('drop', async (e) => {
  const f = e.target.closest?.('[data-folder]');
  const id = e.dataTransfer?.getData('text/orch-thread');
  if (!f || !id) return;
  if (ui.offline) return toast(NEEDS);
  e.preventDefault();
  f.classList.remove('dropin');
  await cmd('rnd.move', { session: id, folder: f.dataset.folder });
});

// ── knowledge, memory ─────────────────────────────────────────────────────
// Knowledge (#/k/) opens the Product Knowledge index page; its links lead to the rest (N1, M262). No index page:
// "No Product Knowledge yet".
const knowledgeIndex = (pages) => (pages ?? []).filter((f) => /(^|\/)index\.html?$/.test(f)).sort((a, b) => a.split('/').length - b.split('/').length)[0] ?? null;
function fileView(p) {
  if (!p) {
    if (ui.knowledge == null) { crumbs(['Knowledge']); return empty('Loading...'); }
    const ix = knowledgeIndex(ui.knowledge);
    if (!ix) { crumbs(['Knowledge']); return `<div class="page"><div class="rhead"><div><h1 class="tight">Knowledge</h1><span class="muted">No Product Knowledge yet</span></div></div><p class="faint">The product owner writes it: what the product is today, page by page.</p></div>`; }
    p = ix;
  }
  crumbs(['Knowledge', '#/k/'], ...(p === knowledgeIndex(ui.knowledge) ? [] : [[esc(pageName(p))]]));
  return frame(docUrl(p), pageName(p));
}
// Persona Memory: what this persona learned (sections as cards, lessons first), its role brief and starter skills.
function memoryView(p, tab = 'memory') {
  const key = `persona:${p}`;
  const ctx = ui.files[key];
  if (ctx == null) fetchFile(key, `${BASE}/api/persona?persona=${encodeURIComponent(p)}`, (j) => j);
  const tabs = [['memory', 'Memory'], ['role', 'Role brief'], ['skills', 'Starter skills']];
  crumbs(['Persona Memory', '#/'], [esc(pname(p)), href('m', p)], ...(tab !== 'memory' ? [[tabs.find((t) => t[0] === tab)?.[1] ?? '']] : []));
  if (p === 'lead') {
    return `<div class="page">${personaHead(p)}<article class="card prose"><p>The lead is a script, not an AI: it has no memory and no prompt. It passes the owner's words to the product owner (features) or QAQC (bugs), brings their questions back to the chat, opens releases and patches, commits each release when its build is done and tags and ships it when it is achieved.</p></article></div>`;
  }
  if (ctx == null) return `<div class="page">${personaHead(p)}<div class="card faint">Loading...</div></div>`;
  const nav = `<nav class="seg small">${tabs.map(([t, l]) => `<a class="${t === tab ? 'on' : ''}" href="${t === 'memory' ? href('m', p) : href('m', p, t)}">${l}</a>`).join('')}</nav>`;
  let body;
  if (tab === 'memory') {
    const secs = sections(ctx.memory);
    const lessons = secs.filter((x) => /^Lessons/i.test(x.title));
    const rest = secs.filter((x) => !/^Lessons/i.test(x.title));
    let k = 0;
    const n = lessons.reduce((k, x) => k + (x.body.match(/^- /gm) ?? []).length, 0);
    body = `${secs.intro ? `<p class="muted lead-in">${md(secs.intro).replace(/<\/?p>/g, '')}</p>` : ''}
      ${lessons.map((x) => `<section class="card lessons"><h3 class="h">${esc(x.title.replace(/`/g, ""))} <span class="chip">${n} learned</span></h3><div class="prose">${md(x.body).replace(/<li>(.*?)<\/li>/gs, (z, t) => { k += 1; return `<li>${clamp(`les:${p}:${k}`, t, t.length > 330)}</li>`; }) || '<p class="faint">None yet.</p>'}</div></section>`).join('')}
      <div class="memgrid">${rest.map((x) => `<section class="card"><h3 class="h">${esc(x.title.replace(/`/g, ""))}</h3><div class="prose">${md(x.body)}</div></section>`).join('')}</div>`;
  } else {
    const text = tab === 'role' ? ctx.role : ctx.skills;
    body = `<p class="muted lead-in">${tab === 'role' ? 'The brief this persona gets as its system prompt, after the common brief every persona shares.' : 'Checklists, recipes and the Claude Code skills it loads; part of its system prompt.'}</p><article class="card prose">${md(text.replace(/^# .*\n/, '')) || '<p class="faint">None.</p>'}</article>`;
  }
  return `<div class="page">${personaHead(p, nav)}${body}</div>`;
}
const personaHead = (p, right = '') => `<div class="rhead"><div class="row gap12">${avatar(p)}<div class="grow"><h1 class="tight">${esc(pname(p))}</h1><span class="muted">${p === 'lead' ? 'A script' : 'Read before every job; grows with every remark and QAQC report.'}</span></div>${right}</div></div>`;
/** Markdown split at "## " headings: [{ title, body }], with .intro = the text before the first heading. */
function sections(text) {
  const out = [];
  let cur = null;
  let intro = '';
  for (const l of String(text ?? '').split('\n')) {
    if (/^# /.test(l)) continue;
    const h = l.match(/^## (.*)/);
    if (h) { cur = { title: h[1].trim(), body: '' }; out.push(cur); continue; }
    if (cur) cur.body += l + '\n'; else intro += l + '\n';
  }
  out.intro = intro.trim();
  return out;
}
async function fetchFile(key, url, pick = (j) => j.text ?? '') {
  if (key in ui.files) return;
  ui.files[key] = undefined;
  const j = await fetch(url).then((r) => r.json()).catch(() => null);
  if (!j) (ui.filesFailed ??= new Set()).add(key); // asked again when orch is back
  ui.files[key] = pick(j ?? {});
  ui.last.main = '';
  schedule();
}
/** Has any persona a memory file? The Memory group is not shown while none has (N1). */
async function loadMemory() {
  const l = await Promise.all(PERSONAS.filter((p) => p !== 'lead').map((p) => fetch(`${BASE}/api/memory?persona=${encodeURIComponent(p)}`).then((r) => r.json()).then((j) => !!String(j.text ?? '').trim()).catch(() => null)));
  if (l.every((x) => x === null)) return; // offline: what is on screen stays
  const has = l.some(Boolean);
  if (has !== ui.memHas) { ui.memHas = has; $('#side').__m = ''; if (data) render(); }
}
async function loadKnowledge() {
  const j = await fetch(`${BASE}/api/docs`).then((r) => r.json()).catch(() => null);
  if (!j) return; // offline: the list on screen stays
  ui.knowledge = j.pages ?? [];
  ui.pages = {}; // release documents grow too
  $('#side').__m = '';
  if (data) render();
}

// ── engine ────────────────────────────────────────────────────────────────
function agentCard(a) {
  const last = logOf(a).filter((x) => x.kind !== 'run').at(-1);
  const wait = a.status === 'waiting';
  const held = pausedWait(a) || a.status === 'stopped';
  return `<a class="acard${ui.drawer?.id === a.id ? ' on' : ''}" data-s="${agStatus(a)}" href="${href('a', a.id)}"><div class="row gap8 top">${avatar(a.role)}<div class="grow"><b>${esc(pname(a.role))}</b> <span class="mono faint">${esc(a.id)}</span><div class="faint small two">${esc(jobText(a))}${a.release ? ` · ${esc(a.release)}` : ''}</div></div>${statusChip(agStatus(a), waitsOn(a))}</div>
    ${isActive(a) ? todoBar(a) : ''}${wait ? `<div class="why">${warn(waitsOn(a))}${esc(waitsOn(a))}</div>` : held ? `<div class="why paused">${esc(waitsOn(a))}</div>` : last ? `<div class="lastline" data-k="${last.kind}">${esc(shortLine(last))}</div>` : ''}
    <div class="row gap12 faint small foot"><span>${spent(a)}</span>${money(a) ? `<span>${money(a)}</span>` : ''}${a.runs > 1 ? `<span>${a.runs} runs</span>` : ''}<span>${a.status === 'running' ? `active ${ago(a.last_output_at)}` : ago(a.ended_at ?? a.last_output_at)}</span></div></a>`;
}
function logOf(a) { return a.demo_log ?? ui.logs[a.id]?.lines ?? []; }
// ── the session drawer: one agent's log beside whatever is open (from below on a phone) ──
let drawerBack = null; // where the focus returns to
function openDrawer(id) {
  if (ui.drawer?.id === id) return;
  if (!ui.drawer) drawerBack = document.activeElement;
  ui.drawer = { id, total: 0 };
  $('#dlog').innerHTML = ''; // never the last agent's lines under this one's name
  drawerLog();
  if (!data) return;
  ui.last.main = '';
  render();
  $('#drawer .x')?.focus({ preventScroll: true });
}
function closeDrawer() {
  if (!ui.drawer) return;
  ui.drawer = null;
  ui.last.main = '';
  render();
  if (drawerBack?.isConnected) drawerBack.focus({ preventScroll: true });
}
function drawer() {
  const el = $('#drawer');
  const a = ui.drawer && agent(ui.drawer.id);
  document.body.classList.toggle('drawer-open', !!a);
  el.inert = !a;
  if (!a) return;
  // A3: the drawer starts under the top bar (a banner or the offline strip may sit above it), so "Files N" and the
  // crumbs stay clickable; on a phone the bottom sheet stops under the bar.
  const bar = Math.max(0, Math.round($('#topbar')?.getBoundingClientRect().bottom ?? 0));
  const top = PHONE.matches ? '' : `${bar}px`;
  const max = PHONE.matches ? `calc(100dvh - ${bar}px)` : '';
  if (el.style.top !== top) el.style.top = top;
  if (el.style.maxHeight !== max) el.style.maxHeight = max;
  const why = waitsOn(a);
  const head = `<div class="dhead">${avatar(a.role)}<div class="grow"><div class="row gap8"><b>${esc(pname(a.role))}</b><span class="mono faint">${esc(a.id)}</span>${statusChip(agStatus(a), why)}</div>
      <div class="dsub">${a.release ? `<a href="${a.task ? href('r', a.release, 't', a.task) : href('r', a.release, 'thread')}">${esc(a.release)} · ${esc(jobText(a))}</a>` : esc(jobText(a))}</div></div><button class="iconbtn x" data-close aria-label="Close the session"><svg viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></button></div>
    <div class="dfacts"><span>started ${clock(a.started_at)}</span><span>${spent(a)}</span>${money(a) ? `<span>${money(a)}</span>` : ''}${a.runs > 1 ? `<span>${a.runs} runs</span>` : ''}<span>last output ${ago(a.last_output_at)}</span></div>
    ${why && (pausedWait(a) || a.status === 'stopped') ? `<div class="why paused"><span class="grow">${esc(why)}</span></div>` : why ? `<div class="why">${warn(why)}<span class="grow">${esc(why)}</span>${onYou(a) ? '<a class="btn primary small" href="#/chat">Answer</a>' : ''}</div>` : ''}
    ${a.todo?.length ? `<div class="dtodo"><div class="row between"><b>Task list</b><span class="faint">${todoNow(a).d} of ${todoNow(a).n}${a.todo_at ? ` · ${ago(a.todo_at)}` : ''}</span></div>${todoList(a.todo)}</div>` : isActive(a) ? '<div class="dtodo faint small">No task list yet.</div>' : ''}
    ${a.summary && a.status !== 'running' ? `<div class="dsum">${clamp(`sum:${a.id}`, mdx(a.summary, a.release && rel(a.release)), a.summary.length > 260)}</div>` : ''}`;
  put($('#dtop'), head);
}
const logLine = (l) => {
  const t = l.at ? `<time>${clock(l.at)}</time>` : '';
  if (l.kind === 'run') return `<div class="lrun">${esc(l.text)}${l.at ? ` · ${clock(l.at)}` : ''}</div>`;
  if (l.kind === 'tool') { const x = tidy(l.text); const [, name, arg] = x.match(/^(\S+)\s*([\s\S]*)$/) ?? [null, x, '']; return `<div class="lt" role="button" tabindex="0" title="Show all of it"><span class="ltn">${esc(name)}</span><span class="lta">${esc(arg)}</span>${t}</div>`; }
  return `<div class="ls" data-k="${esc(l.kind)}">${l.kind === 'say' || l.kind === 'result' ? mdx(l.text) : `<span>${esc(l.text)}</span>`}${t}</div>`;
};
/** Fetches the log of the open drawer and adds only what is new, so an opened line and the scroll stay. */
async function drawerLog() {
  const d = ui.drawer;
  if (!d || d.busy) return;
  d.busy = true;
  const j = await fetch(`${BASE}/api/log/${encodeURIComponent(d.id)}?n=600`).then((x) => x.json()).catch(() => null);
  d.busy = false;
  if (!j?.lines || ui.drawer !== d) return;
  const box = $('#dlog');
  const fresh = !d.shown;
  const stick = fresh || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const add = j.total - d.total;
  if (fresh || DEMO || add < 0 || add > j.lines.length) box.innerHTML = j.lines.map(logLine).join('') || '<div class="empty small">No output yet.</div>';
  else if (add > 0) box.insertAdjacentHTML('beforeend', j.lines.slice(-add).map(logLine).join(''));
  d.shown = true;
  d.total = j.total;
  if (stick) box.scrollTop = box.scrollHeight;
}
setInterval(() => { const a = data && ui.drawer && agent(ui.drawer.id); if (a && (a.status === 'running' || a.last_output_at !== ui.drawer.seen)) { ui.drawer.seen = a.last_output_at; drawerLog(); } }, 2500);

// ── the bell ──────────────────────────────────────────────────────────────
// The engine rings on its own Mac (lib/bell.mjs) and stamps the question. A page open on another device rings at
// the same stamps. Browsers allow sound only after a first click or key on the page, so a ring before that waits for it.
let audio = null;
let owed = false;
function chime() {
  audio ??= new AudioContext();
  if (audio.state !== 'running') { owed = true; audio.resume().catch(() => {}); return; }
  owed = false;
  for (const [t, f] of [[0, 880], [0.28, 1174.7], [0.9, 880], [1.18, 1174.7]]) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, audio.currentTime + t);
    g.gain.exponentialRampToValueAtTime(0.35, audio.currentTime + t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.9);
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + t);
    o.stop(audio.currentTime + t + 1);
  }
}
function bell() {
  const qs = needs();
  document.title = `${qs.length && !DEMO ? `(${qs.length}) Waiting for you · ` : ''}${HOME ? 'orch' : `${data.project?.name ?? 'Project'} · orch`}`;
  if (!qs.length) owed = false;
  if (DEMO || data.here || !data.config.bellEveryMin) return;
  const stamp = qs.map((q) => q.rung_at ?? '').sort().at(-1);
  if (!stamp || stamp <= (localStorage.getItem('orch-rung') ?? '')) return;
  localStorage.setItem('orch-rung', stamp);
  chime();
}
for (const k of ['pointerdown', 'keydown']) document.addEventListener(k, () => { if (owed) audio.resume().then(chime).catch(() => {}); });

/** When the engine could not go on by itself, the main orch was woken: what for, and what it fixed. */
function repairs() {
  const es = S().escalations ?? [];
  const open = es.filter((e) => e.status === 'open');
  const fixed = es.filter((e) => e.status !== 'open');
  return `${open.length ? `<section class="card bad"><h3 class="h">Main orch woken</h3>${open.map((e) => `<p>${esc(e.text)}</p>`).join('')}</section>` : ''}${fixed.length ? `<details class="card"><summary>${fixed.length} fixed by the main orch</summary>${fixed.map((e) => `<p><b>${esc(e.text)}</b><br><span class="muted">${esc(e.fix ?? '')}</span></p>`).join('')}</details>` : ''}`;
}
// ── TTS: which voice reads messages aloud (web/say.js, lib/tts.mjs) ─────────
const TTS_NAME = { browser: 'Browser voice', voca: 'tiny-voca', kokoro: 'Kokoro' };
const TTS_SAMPLE = 'This is how messages sound. Tap any word while I talk and I jump there. The button pauses and plays, and a message you played once plays again at once.';
function ttsLoad() {
  const t = (ui.tts ??= { status: null, kvoices: null, bvoices: [], asked: false });
  if (!t.asked) {
    t.asked = true;
    fetch(`${BASE}/api/tts`).then((r) => r.json()).then((j) => { t.status = j.kokoro; schedule(); }).catch(() => { t.status = { ok: false, why: 'The engine did not answer' }; schedule(); });
    if (typeof speechSynthesis !== 'undefined') {
      const read = () => { t.bvoices = speechSynthesis.getVoices().map((v) => ({ id: v.voiceURI, name: v.name, lang: v.lang, local: v.localService, def: v.default })); schedule(); };
      read();
      speechSynthesis.addEventListener('voiceschanged', read);
    }
  }
  if (t.status?.ok && !t.kvoices && !t.kasked) {
    t.kasked = true;
    fetch(`${BASE}/api/tts/voices`).then((r) => r.json()).then((j) => { t.kvoices = j.voices ?? []; if (j.error) t.kerror = j.error; schedule(); }).catch((e) => { t.kerror = e.message; schedule(); });
  }
  return t;
}
async function ttsSet(next) {
  const cfg = { ...ttsSettings(), ...next };
  if (next.provider && !('voice' in next)) cfg.voice = null;
  reader.stop();
  if (DEMO) { localStorage.setItem('jo.tts', JSON.stringify(cfg)); $('#side').__m = ''; return render(); }
  ui.ttsPending = cfg;
  render();
  if (!(await cmd('tts.set', cfg))) ui.ttsPending = null; // refused: back to what the engine has
}
function ttsView() {
  crumbs(['Engine', '#/activity'], ['TTS']);
  return `<div class="page tts">${ttsBody()}</div>`;
}
/** The read-aloud controls of 0.x: the demo's TTS page, and the Voice section of home Settings (ctx.voiceSection). */
function ttsBody() {
  const t = ttsLoad();
  const cfg = ttsSettings();
  const engine = ui.ttsVoca;
  const kst = !t.status ? 'Checking this Mac...' : t.status.ok ? `Runs on the Mac that runs the engine${t.kvoices ? ` · ${t.kvoices.length} voices` : ''}` : esc(t.status.why);
  const cards = [
    ['browser', 'Browser voice', 'Built into this browser. Nothing to download; the voices differ per device.', typeof speechSynthesis === 'undefined' ? 'This browser has no voices' : `${t.bvoices.length} voices on this device`],
    ['voca', 'tiny-voca', 'The TSVG voice, run in this tab. About 32 MB once, then it works offline.', engine === 'ready' ? 'Loaded in this tab' : engine === 'loading' ? esc(ui.ttsLoading ?? 'Loading...') : 'Loads on first use'],
    ['kokoro', 'Kokoro', 'The best voice. The page asks the engine; this Mac voices it and keeps the sound.', kst],
  ];
  const pick = (v, label, sub = '') => `<button class="vopt${(cfg.voice ?? null) === v ? ' on' : ''}" data-ttsvoice="${esc(v ?? '')}">${esc(label)}${sub ? `<span>${esc(sub)}</span>` : ''}</button>`;
  let voices = '';
  if (cfg.provider === 'browser') {
    const l = [...t.bvoices].sort((a, b) => (b.lang.startsWith('en') - a.lang.startsWith('en')) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
    const groups = {};
    for (const v of l) (groups[v.lang.split('-')[0] === 'en' ? `English (${v.lang})` : v.lang] ??= []).push(v);
    voices = `<div class="vgroup"><div class="vg">Default</div><div class="vlist">${pick(null, 'The browser default')}</div></div>${Object.entries(groups).map(([g, vs]) => `<div class="vgroup"><div class="vg">${esc(g)}</div><div class="vlist">${vs.map((v) => pick(v.id, v.name, v.local ? '' : 'online')).join('')}</div></div>`).join('')}`;
  } else if (cfg.provider === 'voca') {
    voices = `<div class="vgroup"><div class="vlist">${VOCA_VOICES.map(([v, n]) => `<button class="vopt${(cfg.voice ?? 'M2') === v ? ' on' : ''}" data-ttsvoice="${v}">${n}<span>${v}</span></button>`).join('')}</div></div>`;
  } else if (!t.status?.ok) voices = `<div class="card faint">${kst}</div>`;
  else if (!t.kvoices) voices = `<div class="card faint">${t.kerror ? esc(t.kerror) : 'Starting Kokoro on this Mac...'}</div>`;
  else {
    const groups = {};
    for (const v of t.kvoices) (groups[kokoroLang(v)] ??= []).push(v);
    const order = Object.keys(groups).sort((a, b) => (b.startsWith('American') - a.startsWith('American')) || (b.startsWith('British') - a.startsWith('British')) || a.localeCompare(b));
    voices = order.map((g) => `<div class="vgroup"><div class="vg">${esc(g)}</div><div class="vlist">${groups[g].map((v) => `<button class="vopt${(cfg.voice ?? 'af_heart') === v ? ' on' : ''}" data-ttsvoice="${esc(v)}">${esc(kokoroLabel(v).split(' · ')[0])}<span>${esc(kokoroLabel(v).split(' · ')[1].split(' ').pop())}</span></button>`).join('')}</div></div>`).join('');
  }
  return `<div class="tts"><h2 class="tight">Read aloud</h2>
    <p class="muted">Every message has a speaker button. It reads the message with the voice you pick here and lights up each word as it is said. Tap a word to jump there; the button pauses and plays. Picking a voice plays it.${DEMO ? ' In the demo your pick stays in this browser.' : ' Your pick holds on every device you open this page on.'}</p>
    <div class="provs" role="radiogroup" aria-label="Voice engine">${cards.map(([id, name, what, st]) => `<button role="radio" aria-checked="${cfg.provider === id}" class="prov${cfg.provider === id ? ' on' : ''}" data-ttsprov="${id}"><b>${name}</b><span class="pw">${what}</span><span class="ps">${st}</span></button>`).join('')}</div>
    <h3>Try it</h3>
    <div class="card trysay"><div class="bt" data-say="tts-sample">${esc(TTS_SAMPLE)}</div><div class="bm">${sayBtn('tts-sample')}<span class="faint">${esc(TTS_NAME[cfg.provider])} · ${esc(cfg.provider === 'browser' ? (t.bvoices.find((v) => v.id === cfg.voice)?.name ?? 'default voice') : cfg.provider === 'kokoro' ? kokoroLabel(cfg.voice ?? 'af_heart') : (cfg.voice ?? 'M2'))}</span></div></div>
    <div class="row gap8 ttsbar"><h3 class="grow">Voice</h3><span class="faint small">Speed</span><div class="seg small">${[0.8, 1, 1.2, 1.5].map((r) => `<button class="${cfg.rate === r ? 'on' : ''}" data-ttsrate="${r}">${r}x</button>`).join('')}</div></div>
    ${voices}
  </div>`;
}

// ── home Settings (web/settings.js) and Install (web/install.js): drawn by their own files ──
// window.orchSettings = { view(ctx), bind(root, ctx) } and window.orchInstall = { banner(ctx), button(ctx), bind(root, ctx) }.
// A missing file shows nothing and breaks nothing; without settings.js the Voice controls still show here.
function settingsView() {
  crumbs(['Settings']);
  const S7 = window.orchSettings;
  if (S7?.view) { try { return S7.view(ctx()); } catch (e) { console.error(e); } }
  return `<div class="page tts">${ttsBody()}</div>`;
}
// The service worker's messages (usage, save everything, clear media) are asked by web/settings.js alone: app.js's
// own swAsk read a progress shape web/sw.js never sent, and nothing called it (removed in 1.1.0, S9).
// dlgOpen, dlgClose and toast: home Settings > Owner-test runner asks in the shared dialog (1.6.0 P2); its buttons
// other than Cancel reach the opener's onAct.
function ctx() {
  return { data, cmd, homeCall, offline: !!ui.offline, voiceSection: ttsBody, put, schedule, route: ui.route, toast, dlgOpen, dlgClose };
}
/** After every render: the settings page binds to what it drew; the banner and the Install button go in their places. */
function mounts() {
  const c = ctx();
  if (HOME && ui.route[0] === 'settings' && window.orchSettings?.bind) { try { window.orchSettings.bind($('#main'), c); } catch (e) { console.error(e); } }
  const I = window.orchInstall;
  let ban = $('#banner');
  if (!ban) { ban = document.createElement('div'); ban.id = 'banner'; document.querySelector('.mainwrap')?.prepend(ban); }
  let foot = $('#sidefoot');
  if (!foot) { foot = document.createElement('div'); foot.id = 'sidefoot'; $('#sidebar')?.append(foot); }
  if (DEMO || !I) return;
  try {
    put(ban, I.banner?.(c) ?? '');
    put(foot, HOME ? I.button?.(c) ?? '' : '');
    I.bind?.(document.body, c);
  } catch (e) { console.error(e); }
}

function activityView() {
  const ev = [...S().events].reverse().slice(0, 300);
  let lastDay = '';
  return `<div class="page">${crumbs(['Engine', '#/'], ['Activity'])}<h2 class="tight">Activity</h2>${repairs()}<div class="timeline">${ev.map((e) => {
    const d = day(e.at);
    const sep = d !== lastDay ? `<div class="day">${esc(d)}</div>` : '';
    lastDay = d;
    return `${sep}<div class="ev" data-k="${esc(e.kind)}"><span class="faint mono">${clock(e.at)}</span><i></i><span>${rich(e.text, e.release && rel(e.release))}</span>${e.release ? `<a class="chip link" href="${href('r', e.release)}">${esc(e.release)}</a>` : ''}</div>`;
  }).join('')}</div></div>`;
}

// ── after a render ─────────────────────────────────────────────────────────
function after() {
  if (DEMO) return;
  const [a, b, c, d] = ui.route;
  let want = [];
  if (a === 'r' && (!c || c === 'thread')) want = agentsOf(rel(b) ?? { id: null }).filter(isActive).map((x) => x.id);
  else if (a === 'r' && c === 't') want = [rel(b)?.tasks.find((t) => t.id === d)?.agent];
  else if (a === 'r' && c === 'q') want = [rel(b)?.qaqc.find((q) => q.aspect === d)?.agent];
  else if (a === 'chat') want = S().agents.filter((x) => isActive(x) && (talkOf(x.id) || !x.release)).map((x) => x.id);
  else if (!a || a === 'settings') want = running().map((x) => x.id);
  for (const id of want.filter(Boolean)) {
    const ag = S().agents.find((x) => x.id === id);
    if (!ag || (ui.logs[id] && (ag.status !== 'running' || ui.logs[id].at > Date.now() - 5000))) continue;
    ui.logs[id] = { at: Date.now(), lines: ui.logs[id]?.lines ?? [] };
    fetch(`${BASE}/api/log/${id}?n=4`).then((r) => r.json()).then((j) => { ui.logs[id] = { at: Date.now(), lines: j.lines ?? [] }; schedule(); }).catch(() => {});
  }
}

// ── input ─────────────────────────────────────────────────────────────────
// S1c: a press of Send leaves the focus in the box (the button never takes it), so on a phone the keyboard stays open
// and a second press of a double click finds the box focused. It runs while a send is going too: busy Send is
// aria-disabled, not disabled, so mouse, touch and pen presses all reach it (1.3.2 F146).
document.addEventListener('mousedown', (e) => { if (e.target.closest?.('#sendBtn') && document.activeElement?.id === 'chatText') e.preventDefault(); });
document.addEventListener('click', async (e) => {
  if (ui.attachMenu && !e.target.closest('.attwrap')) { ui.attachMenu = false; render(); }
  if (ui.sendMenu && !e.target.closest('.split')) { ui.sendMenu = false; render(); }
  if (ui.offline && e.target.closest('a[href="#/rnd/new"]')) { e.preventDefault(); return toast(NEEDS); }
  const link = e.target.closest('a[href^="#/a/"]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); return openDrawer(decodeURIComponent(link.getAttribute('href').slice(4))); }
  const line = e.target.closest('.lt');
  if (line && !String(getSelection())) return line.classList.toggle('open');
  const t = e.target.closest('[data-othpick],[data-qchange],[data-of-close-rail],#railBtn,#rscrim,[data-expand],[data-goto],[data-close],#dscrim,#jump,[data-toggle],[data-filter],[data-pick],[data-submit],[data-unattach],[data-reply],[data-endtalk],[data-rndnew],[data-rndstop],[data-rnddel],[data-rndname],[data-rndpin],[data-thread],[data-rndmove],[data-rndmoveto],[data-rndmovenew],[data-foldnew],[data-fold],[data-foldname],[data-folddel],[data-obdrop],[data-psave],[data-parchive],[data-pdelete],[data-pclearlogo],[data-plogopick],[data-pstar],#attachBtn,[data-attnew],[data-rename],[data-markup],[data-recstop],#threadsBtn,[data-tl],[data-ttsprov],[data-ttsvoice],[data-ttsrate],#sendBtn,#sendTo,[data-target],#micBtn,[data-engine],#menuBtn,#scrim');
  if (!t) return;
  if (ui.offline && t.matches(ONLINE_ONLY)) { e.preventDefault(); return toast(NEEDS); } // offline: only messages and form answers wait
  if (t.hasAttribute('data-close') || t.id === 'dscrim') return closeDrawer();
  if (t.id === 'railBtn') return railToggle(WIDE.matches ? true : !document.body.classList.contains('rail-sheet'));
  if (t.id === 'rscrim') return railToggle(false);
  if (t.hasAttribute('data-of-close-rail')) { if (window.orchFiles) return; return railToggle(false); } // files.js closes its own rail
  if (t.id === 'jump') { const l = $('#chatlog'); return l.scrollTo({ top: l.scrollHeight }); }
  if (t.dataset.expand) { const k = t.dataset.expand; ui.expanded.has(k) ? ui.expanded.delete(k) : ui.expanded.add(k); ui.last.drawer = ''; ui.hold = true; return render(); }
  if (t.dataset.goto) return goTo(t.dataset.goto);
  if (t.dataset.toggle) {
    e.preventDefault();
    const k = t.dataset.toggle;
    const was = t.hasAttribute('aria-expanded') ? t.getAttribute('aria-expanded') === 'true' : ui.open.has(k);
    toggleGroup(k, was && !ui.open.has(k)); // what it showed is what it was: open by default or opened
    return render();
  }
  if (t.id === 'menuBtn' || t.id === 'scrim') { // a phone slides the tree over the page; a wide screen folds it away
    if (t.id === 'menuBtn' && !PHONE.matches) return localStorage.setItem('orch.side', document.body.classList.toggle('side-closed') ? 'closed' : 'open');
    const open = document.body.classList.toggle('side-open');
    drawerInert();
    if (open) setTimeout(() => $('#sidebar a, #sidebar button')?.focus({ preventScroll: true }), 0); // X2: Tab moves through it
    return open;
  }
  if (t.dataset.filter) { ui.threadFilter = t.dataset.filter; ui.room = null; return render(); }
  if (t.dataset.reply) { // a room talk's --options: the same pills as a form; a click sends it (C5)
    if (DEMO) return cmd();
    if (ui.sendBusy || t.disabled) return; // S1: one click, one message
    t.disabled = true;
    ui.sendBusy = true;
    render();
    const ok = await post('chat.send', { text: t.dataset.text, to: t.dataset.reply, attachments: [] }).catch(() => false);
    if (ok?.id && OB?.whenSent) { if ((await OB.whenSent(ok.id, 3000)) === 'waiting') OB.wake?.(); }
    ui.sendBusy = false;
    if (!ok) { t.disabled = false; return render(); }
    if (talkOf(t.dataset.reply)) ui.pick = `room:${t.dataset.reply}`;
    if (ui.offline) toast('Saved on this device: it goes out when the engine is back.');
    return render();
  }
  if (t.dataset.endtalk) {
    if (DEMO) return cmd();
    const k = talkOf(t.dataset.endtalk);
    if (!k || !confirm(`End the talk with ${short(k.role, k.agent)}? It goes on with its work without an answer.`)) return;
    return cmd('room.close', { agent: k.agent });
  }
  if (t.dataset.unattach) { ui.attach.splice(Number(t.dataset.unattach), 1); return render(); }
  if (t.id === 'attachBtn') { if (DEMO) return cmd(); ui.attachMenu = !ui.attachMenu; return render(); }
  if (t.dataset.attnew) { ui.attachMenu = false; render(); return t.dataset.attnew === 'audio' ? startRec() : newDrawing(); }
  if (t.dataset.rename) { ui.renaming = Number(t.dataset.rename); render(); const n = $('#attName'); if (n) { n.focus(); n.setSelectionRange(0, n.value.replace(/\.\w+$/, '').length); } return; }
  if (t.dataset.markup) return markUp(Number(t.dataset.markup));
  if (t.dataset.recstop) { if (ui.rec) { ui.rec.keep = t.dataset.recstop === 'keep'; ui.rec.rec.stop(); } return; }
  if (t.id === 'threadsBtn' || t.dataset.tl) {
    if (TLPHONE.matches) ui.threadsOpen = !ui.threadsOpen;
    else { ui.threadsHidden = !ui.threadsHidden; localStorage.setItem('orch.threads', ui.threadsHidden ? 'closed' : 'open'); }
    return render();
  }
  if (t.dataset.thread) { ui.threadsOpen = false; location.hash = `#/rnd/${t.dataset.thread}`; return; }
  if (ui.moveMenu && !t.dataset.rndmove && t.dataset.rndmoveto == null && !t.dataset.rndmovenew) { ui.moveMenu = null; $('#side').__m = ''; render(); }
  if (t.dataset.rndmove) { if (DEMO) return cmd(); ui.moveMenu = ui.moveMenu === t.dataset.rndmove ? null : t.dataset.rndmove; $('#side').__m = ''; return render(); }
  if (t.dataset.rndmoveto != null) { ui.moveMenu = null; await cmd('rnd.move', { session: t.dataset.sid, folder: t.dataset.rndmoveto }); return; }
  if (t.dataset.rndmovenew) {
    ui.moveMenu = null;
    const name = prompt('New folder');
    if (name?.trim()) await cmd('rnd.move', { session: t.dataset.rndmovenew, folder: name.trim() });
    return render();
  }
  if (t.dataset.foldnew) { e.preventDefault(); if (DEMO) return cmd(); const name = prompt('New folder'); if (name?.trim()) await cmd('rnd.folder.new', { name: name.trim() }); return; }
  if (t.dataset.fold) {
    const f = t.dataset.fold;
    ui.foldShut.has(f) ? ui.foldShut.delete(f) : ui.foldShut.add(f);
    localStorage.setItem('orch.folds', JSON.stringify([...ui.foldShut]));
    return render();
  }
  if (t.dataset.foldname) { const to = prompt('Rename the folder', t.dataset.foldname); if (to?.trim() && to.trim() !== t.dataset.foldname) await cmd('rnd.folder.rename', { from: t.dataset.foldname, to: to.trim() }); return; }
  if (t.dataset.folddel) { if (confirm(`Delete the folder "${t.dataset.folddel}"? Its threads stay, outside any folder.`)) await cmd('rnd.folder.delete', { name: t.dataset.folddel }); return; }
  if (t.dataset.obdrop) { if (confirm('Discard it? It was never delivered.')) await obDiscard(t.dataset.obdrop); return; }
  if (t.dataset.psave != null) return saveProject(t);
  if (t.dataset.parchive) {
    const p = (data.projects ?? []).find((x) => x.id === t.dataset.parchive) ?? data.project;
    if (!p) return;
    if (!p.archived && !confirm(`Archive ${p.name}? Its engine stops; nothing is lost and you can bring it back.`)) return;
    await homeCall('project.archive', { id: p.id, archived: !p.archived });
    return;
  }
  if (t.dataset.pdelete) {
    const p = (data.projects ?? []).find((x) => x.id === t.dataset.pdelete);
    if (!p || !confirm(`Delete ${p.name} for good? Its state, run logs and Persona Memory go. The repository ${p.repo} is not touched.`)) return;
    if (await homeCall('project.delete', { id: p.id })) location.hash = '#/projects';
    return;
  }
  if (t.dataset.plogopick) return document.getElementById('pf-logofile')?.click(); // D2: Tab, Enter and Space reach the file picker
  if (t.dataset.pclearlogo) { ui.pform = { ...(ui.pform ?? {}), logo: '', logoPreview: null }; ui.last.main = ''; return render(); }
  if (t.dataset.pstar) { e.preventDefault(); const p = (data.projects ?? []).find((x) => x.id === t.dataset.pstar); if (!p) return; p.starred = !p.starred; $('#side').__m = ''; render(); await homeCall('project.update', { id: p.id, starred: p.starred }); return; }
  if (t.dataset.rndpin) { const x = S().rnd.sessions.find((y) => y.id === t.dataset.rndpin); await cmd('rnd.pin', { session: x.id, pinned: x.pinned == null }); return; }
  if (t.dataset.pick) { // select only: no request
    const qid = t.dataset.pick;
    (ui.sel[qid] ??= {})[t.dataset.id] = t.dataset.text;
    ui.otherOpen.delete(`${qid}/${t.dataset.id}`); // a picked option closes Other...
    const o = document.getElementById(`oth-${qid}-${t.dataset.id}`);
    if (o) o.value = '';
    return syncForms();
  }
  if (t.dataset.othpick) { // Other...: the owner's own answer in a one-line field; it counts once it is not empty
    ui.otherOpen.add(`${t.dataset.othpick}/${t.dataset.id}`);
    syncForms();
    return document.getElementById(`oth-${t.dataset.othpick}-${t.dataset.id}`)?.focus();
  }
  if (t.dataset.qchange) { ui.changing.add(t.dataset.qchange); ui.last.main = ''; return render(); }
  if (t.dataset.submit) {
    const qid = t.dataset.submit;
    const q = S().questions.find((x) => x.id === qid);
    if (!q || ui.sending.has(qid)) return;
    const answers = Object.fromEntries(formOf(q).map((x) => [x.id, qValue(qid, x.id)]));
    if (Object.values(answers).some((v) => !v)) return toast('Decide every question first.');
    const note = document.getElementById(`note-${qid}`)?.value.trim() ?? '';
    const change = q.status === 'answered';
    ui.sending.add(qid);
    syncForms();
    // Through the outbox, like a message: offline it waits on this device, locked on the form, and goes once. The
    // toast says sent only once the engine confirmed it (X6).
    let item = null;
    let out = 'waiting';
    try {
      item = await post('question.answer', { question: qid, answers, note, ...(change ? { change: true } : {}) });
      if (item) out = ui.offline ? 'waiting' : OB?.whenSent && item.id ? await OB.whenSent(item.id, 3000) : 'sent';
      if (out === 'waiting') OB?.wake?.(); // background sync takes it from here
    } catch { item = null; toast('Could not keep the answers on this device. Try again.'); } finally { ui.sending.delete(qid); } // a failing outbox (storage full) never leaves the form locked
    if (!item) return syncForms();
    ui.changing.delete(qid);
    toast(answerToast(out));
    await outboxLoad();
    ui.last.main = '';
    return render();
  }
  if (t.dataset.ttsprov) {
    if (t.dataset.ttsprov === 'voca' && ui.ttsVoca !== 'ready') { ui.ttsVoca = 'loading'; reader.loadVoca().catch((err) => { ui.ttsVoca = null; toast(err.message); schedule(); }); }
    return ttsSet({ provider: t.dataset.ttsprov });
  }
  if (t.dataset.ttsvoice !== undefined) { await ttsSet({ voice: t.dataset.ttsvoice || null }); return reader.start('tts-sample'); }
  if (t.dataset.ttsrate) return ttsSet({ rate: Number(t.dataset.ttsrate) });
  if (t.dataset.rndnew) { location.hash = '#/rnd/new'; return; }
  if (t.dataset.rndstop) { await cmd('rnd.stop', { session: t.dataset.rndstop }); return; }
  if (t.dataset.rndname) {
    if (DEMO) return cmd();
    ui.renamingThread = t.dataset.rndname;
    $('#side').__m = '';
    render();
    const n = $('#threadName');
    if (n) { n.focus(); n.select(); }
    return;
  }
  if (t.dataset.rnddel) {
    const x = S().rnd.sessions.find((y) => y.id === t.dataset.rnddel);
    if (!confirm(`Delete the thread "${x?.title ?? t.dataset.rnddel}"? Its conversation and its clone of the repository are removed.`)) return;
    if (await cmd('rnd.delete', { session: t.dataset.rnddel }) && rndCur()?.id === t.dataset.rnddel) location.hash = '#/rnd';
    return;
  }
  if (t.id === 'sendBtn') return ui.sendBusy && !e.detail ? false : composeSend(); // Space or Enter on a busy Send: nothing, focus stays on Send
  if (t.id === 'sendTo') { ui.sendMenu = !ui.sendMenu; render(); if (ui.sendMenu) $('#sendMenu [aria-checked="true"]')?.focus(); return; }
  if (t.dataset.target) { ui.pick = t.dataset.target; ui.sendMenu = false; render(); return $('#sendTo')?.focus(); }
  if (t.id === 'micBtn') {
    if (DEMO) return cmd();
    if (ui.rec) { ui.rec.keep = true; return ui.rec.rec.stop(); }
    return startRec();
  }
  if (t.dataset.engine) { // Settings > Engine (N5): pausing needs no confirm, Start undoes it
    if (DEMO) return cmd();
    if (t.dataset.engine === 'start') { if (!confirm('Start the engine? Agents begin working on what is in the chat.')) return; return cmd('engine.start', {}); }
    ui.pausing = Date.now();
    render();
    if (!(await cmd('engine.pause', {}))) ui.pausing = 0;
    return render();
  }
});
document.addEventListener('input', (e) => { if (e.target.dataset?.other) syncForms(); if (e.target.id === 'chatText') growBox(e.target); });
window.visualViewport?.addEventListener('resize', () => growBox()); // a phone's keyboard opens or closes: 40% of what is left
/** Files for the next chat message: from the attach menu, pasted (Cmd+V) or dropped on the box. */
async function attach(files) {
  if (DEMO) return cmd();
  ui.attachMenu = false;
  for (const f of files) {
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    const kind = kindOf(f);
    const name = /^image\.\w+$/.test(f.name) || !f.name ? `pasted-${stamp}.${(f.type.split('/')[1] ?? 'bin').replace('jpeg', 'jpg')}` : f.name.replace(/[^A-Za-z0-9._-]/g, '_');
    const a = { name, kind, path: null, img: kind === 'image' ? URL.createObjectURL(f) : null, file: f };
    ui.attach.push(a);
    upload(a, f);
  }
}
document.addEventListener('change', (e) => { if (e.target.id === 'fileIn' && e.target.files?.length) attach([...e.target.files]); });
document.addEventListener('paste', (e) => {
  if (!['chat', 'rnd'].includes(ui.route[0]) || e.target.closest?.('.qform')) return; // an answer form takes text only
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return; // text pastes as text
  e.preventDefault();
  attach(files);
});
const onChat = (e) => ['chat', 'rnd'].includes(ui.route[0]) && [...(e.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragover', (e) => { if (onChat(e)) { e.preventDefault(); $('.composer')?.classList.add('drop'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('.composer')?.classList.remove('drop'); });
document.addEventListener('drop', (e) => { if (!onChat(e)) return; e.preventDefault(); $('.composer')?.classList.remove('drop'); attach([...e.dataTransfer.files]); });
/** Shows a message of the thread: opens the fold or filter it hides behind, scrolls to it and marks it. */
function goTo(id) {
  if (!document.getElementById(`m-${id}`)) {
    const r = rel(ui.route[1]);
    const m = r?.thread.find((x) => x.id === id);
    if (!m) return;
    if (ui.route[2] !== 'thread') { location.hash = href('r', r.id, 'thread'); return setTimeout(() => goTo(id), 120); }
    ui.threadFilter = 'all';
    if (m.kind === 'lesson') for (const x of r.thread) if (x.kind === 'lesson') ui.expanded.add(`les:${x.id}`);
    render();
  }
  const el = document.getElementById(`m-${id}`);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ui.drawer) return closeDrawer();
  if (e.target.classList?.contains('lt') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return e.target.classList.toggle('open'); }
  // S2: no key sends; a one-line answer field keeps no new line either (its own button sends)
  if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && e.target.matches?.(ONE_LINE)) e.preventDefault();
  // Cmd+Enter and Ctrl+Enter add no new line by themselves in a browser: the box adds it, like Enter
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing && e.keyCode !== 229 && e.target.tagName === 'TEXTAREA' && !e.target.disabled) {
    e.preventDefault();
    e.target.setRangeText('\n', e.target.selectionStart, e.target.selectionEnd, 'end');
    e.target.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (ui.sendMenu && e.target.closest?.('#sendMenu, #sendTo')) sendMenuKey(e);
});
/** S6: the target menu by keyboard: Up and Down move, Enter or Space pick (the entry's own click), Escape closes it
 *  and puts the focus back on the target part, so does Tab. */
function sendMenuKey(e) {
  const items = [...document.querySelectorAll('#sendMenu [role="menuitemradio"]')];
  if (e.key === 'Escape') { e.preventDefault(); ui.sendMenu = false; render(); return $('#sendTo')?.focus(); }
  if (e.key === 'Tab') { e.preventDefault(); ui.sendMenu = false; render(); return $('#sendTo')?.focus(); } // never lost with the menu
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement);
  const n = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
  items[n]?.focus();
}

setInterval(() => data && schedule(), 15000); // keep "ago" fresh
if (!HOME) setInterval(() => { loadKnowledge(); loadMemory(); }, 60000);
readHash();
if (!HOME) { loadKnowledge(); loadMemory(); }
connect();
// Installable, and opens with no engine (web/sw.js). Browsers allow a service worker only on a secure page.
if ('serviceWorker' in navigator && isSecureContext && !DEMO) navigator.serviceWorker.register('/sw.js').catch(() => {});

// For browser tests: ?debug exposes the redraw.
if (new URLSearchParams(location.search).has('debug')) window.orch = { ui, render };
