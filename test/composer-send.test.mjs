// 1.3.0 composer (knowledge/releases/1.3.0/composer.html): S1 one press sends once, S3 the box grows, S4 one row with
// a split Send button, S5 the target menu, S7 offline; 1.3.1 (knowledge/releases/1.3.1/index.html): S1a one row in
// every frame, S1b the right copy hides the row, S1c focus in the box, S1d one toast, S1e a message the device cannot
// keep, S3a the box keeps its scroll, S5a S6a the sheet under 820 px, C1 the CSS leftovers. The page's own functions are
// read out of web/app.js and run in a vm with the real outbox (web/outbox.js) and a stand-in engine that applies a
// client id once and lists it in state.cids, as lib/server.mjs once() does. Time is a virtual clock (C3, 1.3.1 F132):
// every timer of the page, the outbox and the engine runs in time order when a test moves the clock, so the 3 s
// whenSent wait and a 4 s engine always come in the same order, on any machine, whatever the load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
const OUTBOX = fs.readFileSync(path.join(WEB, 'outbox.js'), 'utf8');

/** A virtual clock: timers wait in a queue; advance(ms) runs each one due, in time order, letting every promise
 *  settle (several setImmediate rounds) before and after each. onIdle is called at each settled step (the sampler). */
function virtualClock() {
  let t = 0;
  let n = 0;
  const q = [];
  const c = { onIdle: null };
  c.setTimeout = (f, ms = 0) => { const x = { at: t + Math.max(0, ms || 0), f, n: n++ }; q.push(x); return x; };
  c.clearTimeout = (x) => { const i = q.indexOf(x); if (i >= 0) q.splice(i, 1); };
  c.idle = async () => { for (let i = 0; i < 25; i++) { await new Promise((ok) => setImmediate(ok)); c.onIdle?.(); } };
  c.advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      await c.idle();
      q.sort((a, b) => a.at - b.at || a.n - b.n);
      if (!q.length || q[0].at > end) break;
      const x = q.shift();
      t = x.at;
      x.f();
    }
    t = end;
    await c.idle();
  };
  c.now = () => t;
  return c;
}
let CLK = virtualClock();
const wait = (ms) => CLK.advance(ms);

function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  const m = APP.match(new RegExp(`^const ${name} = `, 'm'));
  if (m && /=> \{$/.test(APP.slice(m.index, APP.indexOf('\n', m.index)))) return APP.slice(m.index, APP.indexOf('\n};\n', m.index) + 3);
  if (m) return APP.slice(m.index, APP.indexOf(';\n', m.index) + 1);
  throw new Error(`no ${name} in web/app.js`);
}
/** The page's OB.on(...) handler: what bridges a delivered message until the stream has it. */
const obOn = () => { const at = APP.indexOf('OB?.on((e) => {'); return APP.slice(at, APP.indexOf('\n});\n', at) + 4); };

/** A stand-in engine: chat.send and rnd.send, each client id applied once and listed in cids (lib/server.mjs once());
 *  it answers after `delay` ms of the virtual clock. The page's state holds the same arrays, so a message is in the
 *  state the moment the engine stores it, before its answer reaches the outbox (the stream faster than the outbox,
 *  1.3.1 F138). A message to an agent not in talks, or to a session in gone, is refused as the engine does. */
function engine({ delay = 0, talks = [], keepsIds = true } = {}) {
  CLK = virtualClock();
  const e = { chat: [], rnd: [], sessions: [{ id: 'R1', messages: [] }, { id: 'R2', messages: [] }], cids: new Map(), cidList: keepsIds ? [] : undefined, calls: [], up: true, delay, talks, gone: new Set(), clk: CLK };
  e.rnd = e.sessions[0].messages;
  e.fetch = async (url, o) => {
    if (!e.up) throw new TypeError('Failed to fetch');
    if (e.delay) await new Promise((ok) => e.clk.setTimeout(ok, e.delay));
    const body = JSON.parse(o.body);
    e.calls.push(body);
    const answer = (status, out) => ({ ok: status === 200, status, redirected: false, url, headers: { get: () => 'application/json' }, json: async () => out });
    if (e.cids.has(body.cid)) return answer(200, { ok: true, result: e.cids.get(body.cid), duplicate: true });
    const a = body.args;
    for (const id of [a.to ?? []].flat()) if (!e.talks.some((t) => t.agent === id && t.status === 'open')) return answer(400, { error: `${id} is not in the main room (it left); a name in the room` });
    if (body.name === 'rnd.send' && e.gone.has(a.session)) return answer(400, { error: 'an existing session' });
    const id = `C${e.chat.length + e.sessions.reduce((n, s) => n + s.messages.length, 0) + 1}`;
    const m = { id, at: new Date().toISOString(), from: 'owner', text: a.text, attachments: a.attachments ?? [], ...(a.to ? { to: a.to } : {}), ...(a.kind ? { kind: a.kind } : {}) };
    let result;
    if (body.name === 'rnd.send') { (e.sessions.find((s) => s.id === (a.session ?? 'R1')) ?? e.sessions[0]).messages.push(m); result = { session: a.session ?? 'R1', message: id }; }
    else { e.chat.push(m); result = m; }
    if (body.cid) { e.cids.set(body.cid, result); e.cidList?.push({ cid: body.cid, at: m.at, result: { ok: true, result } }); }
    return answer(200, { ok: true, result });
  };
  return e;
}

/** The memory store answering a turn of the event loop later, as an IndexedDB transaction does: the outbox's steps
 *  (put, mark tried, delete, tell) then fall between the sampler's steps, as they fall between frames in a browser. */
const idbLike = (s) => Object.fromEntries(Object.entries(s).map(([k, f]) => [k, async (...x) => { await new Promise((ok) => setImmediate(ok)); return f(...x); }]));
/** One open page: the real outbox over `store` (shared across a reload), the page's send path, its rows. */
function page(eng, { store = null, route = ['chat'], talks = eng.talks, reqs, offline = false, stale = false, nowOffset = () => 0, putFails = false } = {}) {
  const toasts = [];
  const send = { id: 'sendBtn' };
  const box = { id: 'chatText', value: '', style: {}, scrollHeight: 40, scrollTop: 0, selectionEnd: 0, focus() { ctx.focused = 'chatText'; ctx.document.activeElement = box; } };
  const clk = eng.clk;
  const ctx = {
    console, URL, JSON, Math, Date, Promise, Map, Set, WeakMap, Array, Object, String, Number, Blob: class { constructor(p, o) { this.parts = p; this.type = o?.type; } },
    setTimeout: clk.setTimeout, clearTimeout: clk.clearTimeout, setInterval: () => 0, clearInterval: () => {},
    DEMO: false, HOME: false, BASE: '', PROJ: 'proja', NEEDS: 'This needs the engine.',
    document: { activeElement: null, body: { id: '' }, addEventListener: () => {} },
    ui: { route, attach: [], rec: null, pick: null, sendMenu: false, sendBusy: false, offline, outbox: [], obSig: '[]', sentAns: {}, dropped: new Set(), sentMsg: new Map(), started: true },
    data: { project: { name: 'Alpha' }, state: { chat: eng.chat, talks, agents: [], cids: eng.cidList, rnd: { sessions: eng.sessions } }, ...(reqs ? { openRequests: reqs } : {}), ...(stale ? { stale: true } : {}) },
    toast: (t, ms) => toasts.push([t, ms ?? 2800]), render: () => { ctx.renders = (ctx.renders ?? 0) + 1; ctx.onRender?.(); }, strip: () => {}, schedule: () => {}, cmd: async () => null,
    SETUP: () => false, rndCur: () => (ctx.ui.route[0] === 'rnd' ? { id: ctx.ui.route[1] ?? 'R1' } : null),
    openTalks: () => talks.filter((t) => t.status === 'open'),
    upload: async (a) => { a.path = `/inbox/${a.name}`; },
    getComputedStyle: () => ({ borderTopWidth: '1px', borderBottomWidth: '1px' }),
    window: { visualViewport: { height: 900 }, innerHeight: 900, isSecureContext: true, addEventListener: () => {} },
    $: (s) => (s === '#chatText' ? box : s === '#chatlog' ? { scrollHeight: 1000, scrollTop: 0, clientHeight: 400 } : null),
    box, send, toasts,
  };
  vm.createContext(ctx);
  vm.runInContext(OUTBOX, ctx);
  ctx.OB = ctx.OrchOutbox.create({ store: store ?? idbLike(ctx.OrchOutbox.memoryStore()), fetch: eng.fetch, now: () => Date.now() + nowOffset() });
  ctx.OB.wake = () => { ctx.woke = (ctx.woke ?? 0) + 1; };
  if (putFails) ctx.OB.put = async () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
  const names = ['esc', 'hhmm', 'clock', 'refusalText', 'OLD_OWNER', 'isMe', 'actorOf', 'P', 'pname', 'ONE', 'short', 'NOFILL', 'UP', 'BRIDGED', 'obId', 'obKind', 'obReason', 'obBad',
    'SEND_GROUPS', 'sendTargets', 'sendDefault', 'payloadReqs', 'goneText', 'sendTarget', 'sendMenu', 'composeBox', 'composer', 'post', 'withTranscripts', 'obLanded', 'obSettle', 'waiting', 'obState', 'pendingBubble', 'outboxLoad', 'growBox', 'recStopped', 'boxFocus', 'composeSend', 'putComposer'];
  vm.runInContext(`let skew = 0; const recBar = () => ''; const attChip = () => ''; const ATT_IC = new Proxy({}, { get: () => '<svg></svg>' }); let put = () => {};\n${names.map(pick).join('\n')}\n${obOn()}\nglobalThis.api = { sendTargets, sendTarget, composeBox, composer, composeSend, waiting, outboxLoad, growBox, recStopped, pendingBubble, putComposer, setPut: (f) => { put = f; } };`, ctx);
  const api = ctx.api;
  /** What the thread shows for the owner's messages of one kind: sent rows from the state, then waiting rows. */
  const rows = (kind = 'chat.send') => [...(kind === 'chat.send' ? eng.chat : eng.sessions.flatMap((s) => s.messages)).map((m) => ['sent', m.text]), ...api.waiting((x) => x.name === kind).map((x) => ['waiting', x.args.text])];
  /** A press of Send: the button takes the focus (as a click does when nothing keeps it in the box), then the handler. */
  const press = (text) => { if (text != null) box.value = text; if (ctx.document.activeElement !== box) ctx.document.activeElement = send; return api.composeSend(); };
  return { ctx, api, box, toasts, rows, press, store: null };
}
/** A press whose answer may take the 3 s whenSent wait (offline, a slow engine): the clock runs past it. */
const pressed = async (p, text) => { const r = p.press(text); await wait(3500); return r; };
const settle = async (p, ms = 400) => { await wait(ms); await p.api.outboxLoad(); };
const count = (eng, text) => eng.chat.filter((m) => m.text === text).length + eng.rnd.filter((m) => m.text === text).length;

// ── S1 ──
for (const [where, route] of [['Lead room', ['chat']], ['R&D thread', ['rnd', 'R1']]]) {
  test(`S1 ${where}: 20 single presses, 20 double clicks, 20 bursts of 5 presses in 1 s: one message each, 0 left`, async () => {
    const eng = engine();
    const p = page(eng, { route });
    for (let i = 0; i < 20; i++) await p.press(`single ${i}`);
    for (let i = 0; i < 20; i++) await Promise.all([p.press(`double ${i}`), p.press()]); // the second click lands while the first is in flight
    for (let i = 0; i < 20; i++) {
      const first = p.press(`burst ${i}`);
      const more = [];
      for (let k = 1; k < 5; k++) { await wait(200); more.push(p.press()); }
      await Promise.all([first, ...more]);
    }
    await settle(p, 10_000);
    for (let i = 0; i < 20; i++) for (const t of [`single ${i}`, `double ${i}`, `burst ${i}`]) assert.equal(count(eng, t), 1, t);
    assert.equal((await p.ctx.OB.list()).length, 0, '0 outbox items left 10 s after');
    assert.equal(p.rows().filter(([k]) => k === 'waiting').length, 0, 'no "Waiting to send" beside a sent copy');
  });
}

test('S1: Send is off from the press until the engine has it; a press in flight sends nothing, even with text typed', async () => {
  const eng = engine({ delay: 1000 });
  const p = page(eng);
  const first = p.press('one');
  await wait(100);
  assert.equal(p.ctx.ui.sendBusy, true);
  assert.match(p.api.composer(), /id="sendBtn" type="button" aria-disabled="true">Send</, 'drawn off, so a redraw cannot turn it on');
  assert.doesNotMatch(p.api.composer(), /id="sendBtn"[^>]* disabled[ >]/, 'never the disabled attribute: a disabled button gets no mousedown (1.3.2 F146)');
  assert.equal(p.box.value, '', 'the box empties at the press');
  assert.equal(p.ctx.focused, 'chatText', 'and keeps the focus');
  assert.equal(await p.press('one'), false, 'typed again in flight: not sent');
  await wait(1000);
  await first;
  assert.equal(p.ctx.ui.sendBusy, false);
  assert.doesNotMatch(p.api.composer(), /disabled="true">Send</);
  assert.equal(count(eng, 'one'), 1);
});

test('S1: the engine answers after 4 s: one "Waiting to send" row that turns into one sent row, never two', async () => {
  const eng = engine({ delay: 4000 });
  const p = page(eng);
  const seen = [];
  const sending = p.press('slow one');
  for (let k = 0; k < 60; k++) { await p.api.outboxLoad(); seen.push(JSON.stringify(p.rows())); await wait(100); }
  await sending;
  await settle(p);
  for (const r of seen) assert.ok(JSON.parse(r).length <= 1, `never two rows: ${r}`);
  assert.ok(seen.includes(JSON.stringify([['waiting', 'slow one']])), 'it waited');
  assert.deepEqual(p.rows(), [['sent', 'slow one']]);
  assert.equal(p.ctx.woke, 1, 'after 3 s with no answer background sync is asked, once');
  assert.equal(count(eng, 'slow one'), 1);
});

test('S1: a reload 1 s after the press gives one message and one row', async () => {
  const eng = engine({ delay: 4000 });
  const store = page(eng).ctx.OrchOutbox.memoryStore(); // one device store, kept across the reload
  let later = 0;
  const a = page(eng, { store });
  a.press('reloaded');
  await wait(1000);
  const b = page(eng, { store, nowOffset: () => later }); // the reloaded page, on the same device store
  await b.api.outboxLoad();
  await b.ctx.OB.flush(); // its first flush: the entry is being sent, so it waits
  later = 31_000; // long after: it tries again, and the engine knows the cid
  await wait(5000);
  const again = b.ctx.OB.flush();
  await wait(4000);
  await again;
  await b.api.outboxLoad();
  assert.equal(count(eng, 'reloaded'), 1);
  assert.deepEqual(b.rows(), [['sent', 'reloaded']]);
  assert.equal((await b.ctx.OB.list()).length, 0);
});

test('S1: a row sent by the service worker, still in the page list, never shows beside its sent copy', async () => {
  const eng = engine();
  const p = page(eng);
  eng.chat.push({ id: 'C9', at: new Date().toISOString(), from: 'owner', text: 'by the sw' });
  eng.cidList.push({ cid: 'c-x', at: eng.chat[0].at, result: { ok: true, result: { id: 'C9' } } });
  // the page's list is from before the service worker's flush marked it: still tries 0, waiting (F138)
  p.ctx.ui.outbox = [{ id: 'c-x', cid: 'c-x', kind: 'chat.send', name: 'chat.send', base: '', args: { text: 'by the sw' }, status: 'waiting', tries: 0, at: new Date().toISOString() }];
  assert.deepEqual(p.rows(), [['sent', 'by the sw']]);
  p.ctx.ui.outbox[0].id = p.ctx.ui.outbox[0].cid = 'c-y'; // another send with the same words: its own row
  assert.equal(p.rows().length, 2);
});

test('S1 edges: an empty box sends nothing; files only post the files; a recording voice note is stopped and sent once', async () => {
  const eng = engine();
  const p = page(eng);
  assert.equal(await p.press('   '), false);
  assert.equal(eng.calls.length, 0, 'no row, no outbox item');
  assert.equal((await p.ctx.OB.list()).length, 0);
  p.ctx.ui.attach = [{ name: 'shot.png', kind: 'image', path: '/inbox/shot.png' }];
  await p.press('');
  assert.deepEqual(eng.chat.at(-1).attachments, ['/inbox/shot.png']);
  assert.equal(eng.chat.at(-1).text, '`shot.png`');
  // a voice note records: Send stops it, it is attached and uploaded, then sent with the text, once
  const stream = { getTracks: () => [] };
  const rec = { mimeType: 'audio/webm', stop() { p.ctx.stops = (p.ctx.stops ?? 0) + 1; p.ctx.setTimeout(() => p.api.recStopped(p.ctx.ui.rec, rec, ['x']), 5); } };
  p.ctx.ui.rec = { rec, stream, chunks: ['x'], tick: 0, keep: false };
  p.box.value = 'with my voice';
  await p.press();
  await p.press(); // pressed again while it stops
  await wait(2000);
  assert.equal(p.ctx.stops, 1);
  const sent = eng.chat.filter((m) => m.text === 'with my voice');
  assert.equal(sent.length, 1);
  assert.match(sent[0].attachments[0], /^\/inbox\/voice-\d{6}\.webm$/);
});

// ── S3 ──
test('S3: 1, 3, 8, 30 lines at 1440x900 and 390x844: lines x line height up to 40% of the visual viewport, then a scroll', () => {
  for (const [w, h, lh, pad] of [[1440, 900, 20, 18], [390, 844, 22, 20]]) {
    const p = page(engine());
    p.ctx.window.visualViewport.height = h;
    const cap = Math.floor(h * 0.4);
    assert.equal(cap, w === 1440 ? 360 : 337);
    for (const n of [1, 3, 8, 30]) {
      const t = { value: 'x\n'.repeat(n - 1) + 'x', style: {}, scrollTop: 0, get selectionEnd() { return this.value.length; } };
      Object.defineProperty(t, 'scrollHeight', { get: () => n * lh + pad });
      p.api.growBox(t);
      const want = Math.min(n * lh + pad + 2, cap);
      assert.equal(t.style.height, `${want}px`, `${n} lines at ${w}`);
      assert.equal(t.style.overflowY, n * lh + pad + 2 > cap ? 'auto' : 'hidden', `${n} lines at ${w}: scrolls only at the cap`);
    }
    // 200 pasted lines: at the cap in the same call, the caret (at the end) in view
    const t = { value: 'y\n'.repeat(199) + 'y', style: {}, scrollTop: 0, get selectionEnd() { return this.value.length; } };
    Object.defineProperty(t, 'scrollHeight', { get: () => 200 * lh + pad });
    p.api.growBox(t);
    assert.equal(t.style.height, `${cap}px`);
    assert.equal(t.scrollTop, 200 * lh + pad, 'scrolled to the caret');
  }
});

test('S3: after a send the box is one line again; a thread at the bottom stays at the bottom', async () => {
  const p = page(engine());
  Object.defineProperty(p.box, 'scrollHeight', { get: () => (p.box.value ? 8 : 1) * 20 + 18 });
  p.box.value = 'a\nb\nc\nd\ne\nf\ng\nh';
  p.api.growBox(p.box);
  assert.equal(p.box.style.height, '180px');
  await p.press();
  assert.equal(p.box.style.height, '40px', 'one line');
  // the log at its bottom follows the box; scrolled up it is left where it is
  const log = { scrollHeight: 1000, scrollTop: 600, clientHeight: 400 };
  p.ctx.$ = (s) => (s === '#chatlog' ? log : p.box);
  p.box.value = 'a\nb';
  p.api.growBox(p.box);
  assert.equal(log.scrollTop, 1000);
  log.scrollTop = 200;
  p.box.value = 'a\nb\nc\nd\ne\nf\ng\nh';
  p.api.growBox(p.box);
  assert.equal(log.scrollTop, 200);
});

// ── S4, S5, S6 ──
const talk = (agent, role, at) => ({ id: `K${agent}`, agent, role, status: 'open', at });
const entries = (html) => [...html.matchAll(/role="menuitemradio" tabindex="-1" aria-checked="(true|false)" class="smi( stale)?" data-target="([^"]+)"><span class="ell">([^<]+)<\/span>(<i>may have ended<\/i>)?/g)].map((m) => [m[4], m[1] === 'true', !!m[2]]);
const groups = (html) => [...html.matchAll(/role="group" aria-label="([^"]+)"/g)].map((m) => m[1]);

test('S4: one row, attach, voice note, the box, a split Send; no To row, no Feature/Bug row, no hint line', () => {
  const p = page(engine());
  const h = p.api.composer();
  const order = ['id="attachBtn"', 'id="micBtn"', 'id="chatText"', 'id="sendBtn"', 'id="sendTo"'].map((x) => h.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), `order ${order}`);
  assert.match(h, /<div class="crow">/);
  assert.match(h, /id="sendTo" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Send to Lead · Feature"[^>]*><span class="ell">Feature<\/span>/);
  assert.doesNotMatch(h, /torow|tonote|data-to=|data-kind=|The product owner takes it into the roadmap|role="radiogroup"/);
  assert.match(h, /<textarea id="chatText" rows="1"/);
  // R&D, Main agent and Setup threads: a plain Send
  const r = p.api.composeBox('Ask R&D');
  assert.match(r, /<button class="btn primary" id="sendBtn" type="button">Send<\/button>/);
  assert.doesNotMatch(r, /sendTo/);
});

test('S5: no agents: only the Lead group, Lead · Feature the default', () => {
  const p = page(engine());
  p.ctx.ui.sendMenu = true;
  const h = p.api.composer();
  assert.deepEqual(groups(h), ['Lead']);
  assert.deepEqual(entries(h), [['Lead · Feature', true, false], ['Lead · Bug', false, false]]);
  assert.match(h, /id="sendMenu" role="menu"/);
  assert.match(h, /aria-expanded="true"/);
});

test('S5: agents in the room: their group, the one that joined last is the default; a pick stays', () => {
  const p = page(engine(), { talks: [talk('A187', 'developer', '2026-12-25T10:00:00Z'), talk('A190', 'qaqc', '2026-12-25T10:05:00Z')] });
  p.ctx.ui.sendMenu = true;
  const h = p.api.composer();
  assert.deepEqual(groups(h), ['Lead', 'In the room']);
  assert.deepEqual(entries(h), [['Lead · Feature', false, false], ['Lead · Bug', false, false], ['Developer A187 · in the room', false, false], ['QAQC A190 · in the room', true, false]]);
  assert.match(h, /aria-label="Send to QAQC A190"[^>]*><span class="ell">A190</);
  p.ctx.ui.pick = 'lead:bug';
  assert.equal(p.api.sendTarget().text, 'Lead · Bug', 'the choice stays until the owner changes it');
});

test('S5: openRequests present and absent; the fallback toast when the picked job ends; 8 per group, then it scrolls', () => {
  const reqs = [{ agent: 'A51', persona: 'product-owner', chat: 'C80', title: 'Billing' }];
  const p = page(engine(), { reqs });
  p.ctx.ui.sendMenu = true;
  const h = p.api.composer();
  assert.deepEqual(groups(h), ['Lead', 'Working on your request']);
  assert.deepEqual(entries(h).at(-1), ['Product owner A51 · add to its request', false, false]);
  p.ctx.ui.pick = 'req:A51';
  assert.equal(p.api.sendTarget().to, 'A51');
  // absent (an older engine, or the job ended): no group, and a picked job falls back once with the toast
  delete p.ctx.data.openRequests;
  assert.deepEqual(groups(p.api.composer()), ['Lead']);
  assert.deepEqual(p.toasts, [['A51 finished. Next message goes to Lead · Feature.', 3000]]);
  assert.equal(p.ctx.ui.pick, null);
  p.api.composer();
  assert.equal(p.toasts.length, 1, 'said once');
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  assert.match(css, /^\.sml \{[^}]*max-height: calc\(8 \* 40px\); overflow-y: auto;/m);
  assert.match(css, /^\.sendmenu \{[^}]*bottom: calc\(100% \+ 8px\);[^}]*width: 280px;/m, 'opens upward, 280 px');
  assert.match(css, /\.mmenu, \.attmenu, \.sendmenu \{ animation: drop var\(--t-drop\) var\(--ease\); \}/, 'the 1.2.0 dropdown motion');
});

test('S7: offline the agents of the saved copy are greyed with "may have ended"; the Lead entries are not', () => {
  const p = page(engine(), { offline: true, talks: [talk('A187', 'developer', '2026-12-25T10:00:00Z')], reqs: [{ agent: 'A51', persona: 'product-owner' }] });
  p.ctx.ui.sendMenu = true;
  assert.deepEqual(entries(p.api.composer()), [['Lead · Feature', false, false], ['Lead · Bug', false, false], ['Developer A187 · in the room', true, true], ['Product owner A51 · add to its request', false, true]]);
  assert.match(p.api.composer(), /<i>may have ended<\/i>/);
});

test('S7, I2: outbox items carry to and kind; an id goes out only for an agent the payload names (W1)', async () => {
  const eng = engine();
  eng.up = false; // offline: they wait
  const p = page(eng, { offline: true, talks: [talk('A187', 'developer', '2026-12-25T10:00:00Z')], reqs: [{ agent: 'A51', persona: 'product-owner' }] });
  p.ctx.ui.pick = 'lead:bug'; await pressed(p, 'a bug');
  p.ctx.ui.pick = 'room:A187'; await pressed(p, 'to the dev');
  p.ctx.ui.pick = 'req:A51'; await pressed(p, 'add this');
  p.ctx.ui.pick = 'room:A99'; p.api.composer(); await pressed(p, 'nobody'); // not in the payload: the default (told once, drawn)
  const l = await p.ctx.OB.list();
  assert.deepEqual(JSON.parse(JSON.stringify(l.map((x) => [x.args.text, x.args.kind, x.args.to ?? null]))), [['a bug', 'bug', null], ['to the dev', 'feature', 'A187'], ['add this', 'feature', 'A51'], ['nobody', 'feature', 'A187']]);
  assert.equal(p.rows().filter(([k]) => k === 'waiting').length, 4, 'each waits once');
});

test('S7: an old outbox item without to (queued by an older page) sends to the lead with its kind', async () => {
  const eng = engine();
  const p = page(eng);
  const store = p.ctx.OrchOutbox.memoryStore();
  await store.put({ cid: 'c-old', seq: 1, base: '', name: 'chat.send', args: { text: 'from 1.2', kind: 'bug', attachments: [] }, at: new Date().toISOString() });
  const ob = p.ctx.OrchOutbox.create({ store, fetch: eng.fetch });
  await ob.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(eng.calls.at(-1))), { name: 'chat.send', args: { text: 'from 1.2', kind: 'bug', attachments: [] }, cid: 'c-old' });
  assert.equal(eng.chat.at(-1).to, undefined);
});

// ── review fixes: the press goes where Send said, a second "ok" waits visibly, a pick follows its agent ──
test('S1, S5: the agent shown on Send left before the press: nothing is sent to the lead; the next press sends there', async () => {
  const eng = engine();
  const talks = [talk('A187', 'developer', '2026-12-25T10:00:00Z')];
  const p = page(eng, { talks });
  p.api.composer(); // Send shows A187 (the default)
  talks[0].status = 'closed'; // it leaves while the owner types
  assert.equal(await p.press('yes, do B'), false);
  assert.equal(eng.calls.length, 0, 'not sent to the lead as a feature');
  assert.deepEqual(p.toasts.at(-1), ['A187 left the room. Press Send again to send this to Lead · Feature.', 3000]);
  assert.equal(p.box.value, 'yes, do B', 'the text stays');
  p.api.composer(); // the redraw shows Lead · Feature
  await p.press();
  assert.deepEqual(JSON.parse(JSON.stringify([eng.chat.at(-1).text, eng.chat.at(-1).kind, eng.chat.at(-1).to ?? null])), ['yes, do B', 'feature', null]);
});

test('S1: a second "ok" that waits is shown, even though an earlier "ok" was sent', async () => {
  const eng = engine();
  const p = page(eng);
  await p.press('ok');
  await settle(p);
  eng.chat[0].at = new Date(Date.now() - 30_000).toISOString(); // sent half a minute ago
  eng.up = false;
  await pressed(p, 'ok');
  await p.api.outboxLoad();
  const l = await p.ctx.OB.list();
  assert.equal(l.length, 1);
  assert.ok(l[0].tries >= 1, 'its flush tried it');
  assert.deepEqual(p.rows(), [['sent', 'ok'], ['waiting', 'ok']]);
});

test('S5: a picked agent stays picked when its request entry becomes a room entry; empty recording still sends the text', async () => {
  const reqs = [{ agent: 'A51', persona: 'product-owner' }];
  const talks = [];
  const p = page(engine(), { reqs, talks });
  p.ctx.ui.pick = 'req:A51';
  talks.push(talk('A51', 'product-owner', '2026-12-25T10:00:00Z')); // A51 comes into the room
  assert.equal(p.api.sendTarget().to, 'A51');
  assert.equal(p.toasts.length, 0, 'no "finished" toast');
  const eng = engine();
  const q = page(eng);
  const rec = { stop() { q.ctx.setTimeout(() => q.api.recStopped(q.ctx.ui.rec, rec, []), 5); } };
  q.ctx.ui.rec = { rec, stream: { getTracks: () => [] }, chunks: [], tick: 0 };
  q.box.value = 'no audio came';
  await q.press();
  await wait(1000);
  assert.equal(count(eng, 'no audio came'), 1);
});

// ── 1.3.1 ──
// S1a (F138): one row per send in every frame. The vm has no frames: what the page draws is what waiting() and the
// state give at the moment of a render, so the sampler reads the rows at every render call and at every settled step
// of the clock (each promise of the outbox, the engine and the page run in between). The engine stores the message
// before its answer reaches the outbox, the order that drew two rows for 100-300 ms in 1.3.0.
const THREADS = [
  ['Lead room', { route: ['chat'] }, 'chat.send', null],
  ['room talk', { route: ['chat'] }, 'chat.send', 'room:A187'],
  ['R&D thread', { route: ['rnd', 'R1'] }, 'rnd.send', null],
  ['Main agent / Setup thread', { route: ['rnd', 'R2'] }, 'rnd.send', null], // the same composer and outbox path (syncRnd)
];
for (const [where, opts, kind, pickKey] of THREADS) {
  for (const [speed, delay] of [['fast', 0], ['slow', 4000]]) {
    test(`S1a ${where}, ${speed} engine: 60 single presses, every render and every step shows each send as exactly one row`, async () => {
      const eng = engine({ delay, talks: [talk('A187', 'developer', '2026-12-25T10:00:00Z')] });
      const p = page(eng, opts);
      if (pickKey) p.ctx.ui.pick = pickKey;
      p.api.composer();
      const bad = [];
      let samples = 0;
      const sample = () => {
        samples += 1;
        const by = new Map();
        for (const [k, t] of p.rows(kind)) by.set(t, [...(by.get(t) ?? []), k]);
        for (const [t, ks] of by) if (ks.length !== 1) bad.push(`${t}: ${ks.join('+')}`);
      };
      p.ctx.onRender = sample;
      eng.clk.onIdle = sample;
      for (let i = 0; i < 60; i++) {
        const sent = p.press(`${where} ${speed} ${i}`);
        // the stream may be drawn before the outbox list is read again: a render with the old list, every step
        if (delay) await wait(delay + 100); else await eng.clk.idle();
        await sent;
        await p.api.outboxLoad();
        sample();
      }
      await wait(10_000);
      sample();
      assert.deepEqual(bad.slice(0, 5), [], `${bad.length} samples with 0 or 2 rows`);
      assert.ok(samples > 600, `sampled ${samples} times`);
      assert.equal(p.rows(kind).length, 60);
      assert.ok(p.rows(kind).every(([k]) => k === 'sent'));
      assert.equal((await p.ctx.OB.list()).length, 0);
    });
  }
}

test('S1a: a render from a list read before the flush marked tries (tries 0, waiting) never draws its stored copy twice', async () => {
  for (const [kind, to, session] of [['chat.send', undefined, undefined], ['chat.send', 'A187', undefined], ['rnd.send', undefined, 'R1']]) {
    const eng = engine({ talks: [talk('A187', 'developer', '2026-12-25T10:00:00Z')] });
    const p = page(eng);
    const x = { id: 'c-1', cid: 'c-1', kind, name: kind, base: '', args: { text: 'go', ...(to ? { to } : {}), ...(session ? { session } : {}) }, status: 'waiting', tries: 0, at: new Date().toISOString() };
    p.ctx.ui.outbox = [x];
    assert.deepEqual(p.rows(kind), [['waiting', 'go']], 'before the engine has it: one waiting row');
    // the engine stores it: the stream's state now holds the message and its cid, the page's list is the old one
    await eng.fetch('/api/cmd', { body: JSON.stringify({ name: kind, args: x.args, cid: 'c-1' }) });
    assert.deepEqual(p.rows(kind), [['sent', 'go']], `${kind} ${to ?? session ?? 'lead'}: the stored copy only`);
    p.ctx.ui.outbox = []; // the list read again; the bridge row of the delivered entry is hidden the same way
    p.ctx.ui.sentMsg.set('c-1', { x, msg: null, left: Date.now() });
    assert.deepEqual(p.rows(kind), [['sent', 'go']]);
  }
});

// S1b (F128): the send's own id ties the row to its stored copy.
test('S1b: "ok" delivered to A187, then "ok" within 5 s to an agent that left: the refused row shows "Not delivered" with Discard', async () => {
  const inRoom = () => [talk('A187', 'developer', '2026-12-25T10:00:00Z'), talk('A190', 'qaqc', '2026-12-25T10:01:00Z')];
  const eng = engine({ talks: inRoom() });
  const p = page(eng, { talks: inRoom() }); // the page's last payload
  p.ctx.ui.pick = 'room:A187'; p.api.composer();
  await p.press('ok');
  assert.equal(eng.chat.length, 1);
  p.ctx.ui.pick = 'room:A190'; p.api.composer();
  eng.talks[1].status = 'closed'; // A190 leaves; the engine has not told the page yet
  await pressed(p, 'ok');
  await p.api.outboxLoad();
  const l = await p.ctx.OB.list();
  assert.equal(l.length, 1);
  assert.equal(l[0].status, 'not-delivered');
  assert.deepEqual(p.rows(), [['sent', 'ok'], ['waiting', 'ok']], 'the refused "ok" shows beside the delivered one');
  const html = p.api.pendingBubble(p.api.waiting((x) => x.name === 'chat.send')[0]);
  assert.match(html, /<span class="obbad">Not delivered: A190 is not in the main room \(it left\); a name in the room<\/span> <button class="idl obdrop" data-obdrop="c-[^"]+">Discard<\/button>/);
  await wait(10_000); await p.api.outboxLoad();
  assert.equal(p.rows().length, 2, 'it stays until Discard or sent again');
});

test('S1b: the same across two R&D threads: "ok" sent in R1 never hides "ok" refused or waiting in R2', async () => {
  const eng = engine();
  const p = page(eng, { route: ['rnd', 'R1'] });
  await p.press('ok');
  p.ctx.ui.route = ['rnd', 'R2'];
  eng.gone.add('R2');
  await pressed(p, 'ok');
  await p.api.outboxLoad();
  assert.deepEqual(p.rows('rnd.send'), [['sent', 'ok'], ['waiting', 'ok']]);
  assert.ok(p.api.waiting((x) => x.name === 'rnd.send').every((x) => x.status === 'not-delivered'));
  eng.gone.delete('R2');
  eng.up = false;
  await pressed(p, 'ok'); // waits (no engine): shown too
  await p.api.outboxLoad();
  assert.equal(p.api.waiting((x) => x.name === 'rnd.send' && x.args.session === 'R2').length, 2);
});

test('S1b: an outbox item with no id (an older page) is hidden only by the same words in the same thread, never when refused', () => {
  const eng = engine({ keepsIds: false }); // and an engine that keeps no ids: the same rule
  const p = page(eng);
  const at = new Date(Date.now() - 1000).toISOString();
  const old = (args, more = {}) => ({ kind: 'chat.send', name: 'chat.send', base: '', args, status: 'waiting', tries: 1, at, ...more });
  eng.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', text: 'ok', to: 'A187' });
  p.ctx.ui.outbox = [old({ text: 'ok', to: 'A187' })];
  assert.deepEqual(p.rows(), [['sent', 'ok']], 'same words, same thread: hidden');
  p.ctx.ui.outbox = [old({ text: 'ok' })];
  assert.equal(p.rows().length, 2, 'same words in another thread (the lead): shown');
  p.ctx.ui.outbox = [old({ text: 'ok', to: 'A187' }, { status: 'not-delivered', reason: 'A187 is not in the main room (it left); a name in the room' })];
  assert.equal(p.rows().length, 2, 'refused: shown');
  eng.chat[0].at = new Date(Date.now() - 120_000).toISOString();
  p.ctx.ui.outbox = [old({ text: 'ok', to: 'A187' })];
  assert.equal(p.rows().length, 2, 'stored a minute before the entry was made: another send');
  // an engine that keeps ids: an item with a cid is never hidden by words
  const e2 = engine();
  const q = page(e2);
  e2.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', text: 'ok' });
  q.ctx.ui.outbox = [old({ text: 'ok' }, { id: 'c-9', cid: 'c-9' })];
  assert.equal(q.rows().length, 2);
  q.ctx.ui.outbox = [old({ text: 'ok' })];
  assert.deepEqual(q.rows(), [['sent', 'ok']], 'no id at all: by words');
});

// S1c (F139): focus in the box after every press.
for (const [where, route] of [['Lead room', ['chat']], ['R&D thread', ['rnd', 'R1']]]) {
  test(`S1c ${where}: the box has the focus after 20 single presses, 20 double clicks and 20 bursts of 5 in 1 s`, async () => {
    const eng = engine();
    const p = page(eng, { route });
    const inBox = () => p.ctx.document.activeElement === p.box;
    const blur = () => { p.ctx.document.activeElement = p.ctx.send; }; // the click took it to Send
    let ok = [0, 0, 0];
    for (let i = 0; i < 20; i++) { blur(); await p.press(`s ${i}`); ok[0] += inBox(); }
    for (let i = 0; i < 20; i++) { blur(); const a = p.press(`d ${i}`); await eng.clk.idle(); blur(); const b = p.press(); await Promise.all([a, b]); blur(); await p.press(); ok[1] += inBox(); }
    for (let i = 0; i < 20; i++) {
      blur();
      const all = [p.press(`b ${i}`)];
      for (let k = 1; k < 5; k++) { await wait(200); blur(); all.push(p.press()); }
      await Promise.all(all);
      ok[2] += inBox();
    }
    assert.deepEqual(ok, [20, 20, 20]);
    // a press that finds the box empty, a press while it sends, a press offline: each leaves it in the box
    blur(); assert.equal(await p.press('   '), false); assert.ok(inBox(), 'empty box');
    p.ctx.ui.sendBusy = true; blur(); assert.equal(await p.press('x'), false); assert.ok(inBox(), 'in flight'); p.ctx.ui.sendBusy = false;
    // never taken from another control the owner went to while it sent
    eng.delay = 1000;
    const s = p.press('slow');
    await eng.clk.idle(); // kept on the device, the box emptied and focused; then the owner goes to the filter
    assert.ok(inBox());
    p.ctx.document.activeElement = { id: 'swFilter' };
    await wait(1100); await s;
    assert.equal(p.ctx.document.activeElement.id, 'swFilter');
  });
}

test('S1c: a mouse press on Send leaves the focus in the box (mousedown default prevented), and only on Send', () => {
  const at = APP.indexOf("document.addEventListener('mousedown'");
  assert.ok(at > 0);
  const line = APP.slice(at, APP.indexOf('\n', at));
  let handler = null;
  const g = vm.createContext({ document: { activeElement: null, addEventListener: (k, f) => { if (k === 'mousedown') handler = f; } } });
  vm.runInContext(line, g);
  const ev = (onSend) => ({ prevented: false, target: { closest: (s) => (s === '#sendBtn' && onSend ? {} : null) }, preventDefault() { this.prevented = true; } });
  g.document.activeElement = { id: 'chatText' };
  const a = ev(true); handler(a); assert.equal(a.prevented, true, 'on Send, from the box');
  const b = ev(false); handler(b); assert.equal(b.prevented, false, 'anywhere else');
  g.document.activeElement = { id: 'swFilter' };
  const c = ev(true); handler(c); assert.equal(c.prevented, false, 'from another control: the press works as usual');
});

// S1c and S1f (1.3.2 F146): a press that lands while a send is still going (the engine's answer held) reaches Send,
// is caught and does nothing else, and the focus never leaves the box.
for (const [where, route] of [['Lead room', ['chat']], ['R&D thread', ['rnd', 'R1']]]) {
  test(`S1c ${where}: presses while the answer is held send nothing twice, change nothing and keep the focus in the box`, async () => {
    const eng = engine({ delay: 2000 });
    const p = page(eng, { route });
    p.box.focus();
    const first = p.press('held');
    await wait(100);
    assert.equal(p.ctx.ui.sendBusy, true, 'the answer is held');
    const html = p.api.composeBox('x');
    assert.match(html, /id="sendBtn" type="button" aria-disabled="true">Send</, 'unavailable to a screen reader');
    assert.doesNotMatch(html, /id="sendBtn"[^>]* disabled[ >]/, 'but pressable, so the mousedown guard runs');
    p.box.value = 'typed meanwhile';
    for (let i = 0; i < 5; i++) {
      const keep = p.ctx.document.activeElement;
      assert.equal(await p.api.composeSend(), false, `press ${i + 2} while busy: nothing`);
      assert.equal(p.ctx.document.activeElement, keep, 'the focus did not move');
      assert.equal(p.ctx.document.activeElement, p.box, 'it is in the box');
    }
    assert.equal(p.box.value, 'typed meanwhile', 'an ignored press never changes the text');
    assert.deepEqual(p.toasts, [], 'no toast');
    assert.equal(p.api.waiting(() => true).length <= 1, true, 'at most one row waiting');
    await wait(2500);
    await first;
    assert.equal(eng.calls.length, 1, 'one call to the engine');
    assert.equal(count(eng, 'held'), 1, 'one stored message');
    assert.equal(count(eng, 'typed meanwhile'), 0);
    assert.equal(p.ctx.document.activeElement, p.box, 'the focus is in the box after the send');
  });
}

test('S1c: Space or Enter on a busy Send does nothing (focus stays on Send); a pointer press goes to composeSend', () => {
  const line = APP.split('\n').find((l) => l.trim().startsWith("if (t.id === 'sendBtn') return"));
  assert.ok(line, 'the click route of Send');
  const calls = [];
  const g = vm.createContext({ ui: { sendBusy: true }, composeSend: () => { calls.push('send'); return true; } });
  const route = vm.runInContext(`(t, e) => {\n${line}\n}`, g);
  assert.equal(route({ id: 'sendBtn' }, { detail: 0 }), false, 'a key while busy: nothing');
  assert.deepEqual(calls, [], 'composeSend is not called, so boxFocus never moves the focus off Send');
  route({ id: 'sendBtn' }, { detail: 1 });
  assert.deepEqual(calls, ['send'], 'a pointer press while busy: composeSend catches it (and keeps the box focused)');
  g.ui.sendBusy = false;
  route({ id: 'sendBtn' }, { detail: 0 });
  assert.deepEqual(calls, ['send', 'send'], 'a key on Send with nothing going sends, as 1.3.0');
});

test('S1c: busy Send keeps the 1.3.1 disabled look in web/app.css (opacity .6; hover and press as 1.3.1)', () => {
  const CSS = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  assert.match(CSS, /#sendBtn\[aria-disabled="true"\] \{ opacity: \.6; cursor: default; \}/);
  assert.doesNotMatch(CSS, /#sendBtn\[aria-disabled="true"\]:(hover|active)/, '1.3.1 Chrome drew hover and the press shift on the disabled Send too');
  assert.doesNotMatch(CSS, /#sendBtn\[disabled\]/, 'no rule for an attribute Send never has');
});

// S1d (F129): one toast per event, with the text of its kind; the fallback is the 1.3.0 S5 default at that moment.
test('S1d: a press after the picked room agent left: one toast "A187 left the room. Press Send again ...", nothing sent', async () => {
  const talks = [talk('A187', 'developer', '2026-12-25T10:00:00Z')];
  const eng = engine({ talks });
  const p = page(eng);
  p.ctx.ui.pick = 'room:A187';
  p.api.composer();
  talks[0].status = 'closed';
  assert.equal(await p.press('do B'), false);
  assert.deepEqual(p.toasts, [['A187 left the room. Press Send again to send this to Lead · Feature.', 3000]]);
  assert.equal(eng.calls.length, 0);
  assert.equal(p.box.value, 'do B', 'the text stays');
  p.api.composer(); // the redraw after the press
  assert.equal(p.toasts.length, 1, 'not told again by the redraw');
  await p.press();
  assert.equal(p.toasts.length, 1);
  assert.deepEqual([eng.chat.at(-1).text, eng.chat.at(-1).to ?? null], ['do B', null]);
});

test('S1d: a press after the picked product owner job finished: one toast "A51 finished. Press Send again ..."', async () => {
  const eng = engine();
  const p = page(eng, { reqs: [{ agent: 'A51', persona: 'product-owner' }] });
  p.ctx.ui.pick = 'req:A51';
  p.api.composer();
  p.ctx.data.openRequests = [];
  assert.equal(await p.press('add this'), false);
  assert.deepEqual(p.toasts, [['A51 finished. Press Send again to send this to Lead · Feature.', 3000]]);
  assert.equal(eng.calls.length, 0);
  assert.equal(p.box.value, 'add this');
});

test('S1d: a payload shows the target gone: one toast "... Next message goes to ...", and the press after it tells nothing', async () => {
  for (const [pickKey, gone, text] of [
    ['room:A187', (p, talks) => { talks[0].status = 'closed'; }, 'A187 left the room. Next message goes to Lead · Feature.'],
    ['req:A51', (p) => { p.ctx.data.openRequests = []; }, 'A51 finished. Next message goes to Lead · Feature.'],
  ]) {
    const talks = [talk('A187', 'developer', '2026-12-25T10:00:00Z')];
    const eng = engine({ talks });
    const p = page(eng, { reqs: [{ agent: 'A51', persona: 'product-owner' }] });
    p.ctx.ui.pick = pickKey;
    p.api.composer();
    gone(p, talks);
    if (pickKey.startsWith('req:')) talks[0].status = 'closed'; // nobody in the room: the fallback is Lead · Feature
    p.api.composer(); // the payload's redraw
    p.api.composer();
    assert.deepEqual(p.toasts, [[text, 3000]]);
    assert.equal(await p.press('next'), true);
    assert.equal(p.toasts.length, 1, 'told once: not again at the press');
    assert.deepEqual([eng.chat.at(-1).text, eng.chat.at(-1).kind, eng.chat.at(-1).to ?? null], ['next', 'feature', null]);
  }
});

test('S1d: a target that comes back and leaves again is told again, once each time', async () => {
  const talks = [talk('A187', 'developer', '2026-12-25T10:00:00Z')];
  const eng = engine({ talks });
  const p = page(eng);
  for (let k = 0; k < 2; k++) {
    talks[0].status = 'open'; p.ctx.ui.pick = 'room:A187'; p.api.composer();
    talks[0].status = 'closed'; p.api.composer(); p.api.composer();
  }
  assert.deepEqual(p.toasts, [['A187 left the room. Next message goes to Lead · Feature.', 3000], ['A187 left the room. Next message goes to Lead · Feature.', 3000]]);
});

test('S1d: the fallback named is the default at that moment: the agent that joined last', async () => {
  const talks = [talk('A187', 'developer', '2026-12-25T10:00:00Z'), talk('A190', 'qaqc', '2026-12-25T10:05:00Z')];
  const eng = engine({ talks });
  const p = page(eng);
  p.ctx.ui.pick = 'room:A187';
  p.api.composer();
  talks[0].status = 'closed';
  assert.equal(await p.press('x'), false);
  assert.deepEqual(p.toasts, [['A187 left the room. Press Send again to send this to QAQC A190.', 3000]]);
});

// S1e (F130)
test('S1e: the outbox cannot keep it: toast "Could not keep the message on this device. Try again." 3 s, text and files stay, Send on, nothing sent', async () => {
  for (const route of [['chat'], ['rnd', 'R1']]) {
    const eng = engine();
    const p = page(eng, { route, putFails: true });
    const files = [{ name: 'shot.png', kind: 'image', path: '/inbox/shot.png' }];
    p.ctx.ui.attach = files;
    assert.equal(await p.press('keep me'), false);
    assert.deepEqual(p.toasts, [['Could not keep the message on this device. Try again.', 3000]]);
    assert.equal(p.box.value, 'keep me');
    assert.equal(p.ctx.ui.attach, files);
    assert.equal(p.ctx.ui.sendBusy, false);
    assert.doesNotMatch(p.api.composeBox('x'), /disabled="true">Send</);
    assert.equal(eng.calls.length, 0);
    assert.equal(p.ctx.document.activeElement, p.box);
  }
});

// S3a (F127): the composer redraw keeps the box's whole inline style and its scroll position.
test('S3a: a box at its cap keeps overflow auto, its height and its scroll position across composer redraws', () => {
  const p = page(engine());
  const html = (n) => `<div class="chatcol">${n}</div>`;
  const mk = () => ({ id: 'chatText', value: '', scrollTop: 0, selectionStart: 0, selectionEnd: 0, style: { cssText: '' }, focus() { p.ctx.document.activeElement = this; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; this.scrollTop = 999; } }); // a browser scrolls the caret into view
  let cur = mk();
  cur.value = 'line\n'.repeat(29) + 'line';
  cur.style.cssText = 'height: 360px; overflow-y: auto;';
  cur.scrollTop = 240;
  cur.selectionStart = cur.selectionEnd = 12;
  p.ctx.document.activeElement = cur;
  p.ctx.$ = (s) => (s === '#chatText' ? cur : null);
  const box = { __m: '' };
  // put() keeps the element but drops its style attribute (the html has none), as patch() does
  p.api.setPut((el, h) => { el.__m = h; cur.style.cssText = ''; cur.scrollTop = 0; });
  for (const why of ['dropdown opening', 'an agent joining', 'a new message', 'offline', 'back online']) {
    p.api.putComposer(box, html(why));
    assert.equal(cur.style.cssText, 'height: 360px; overflow-y: auto;', why);
    assert.equal(cur.scrollTop, 240, why);
  }
  // or puts a new box in its place (the row moved): the same, with the text, the caret and the focus
  p.api.setPut((el, h) => { el.__m = h; cur = mk(); });
  p.api.putComposer(box, html('attachments row'));
  assert.deepEqual([cur.style.cssText, cur.scrollTop, cur.value.split('\n').length, cur.selectionEnd, p.ctx.document.activeElement === cur], ['height: 360px; overflow-y: auto;', 240, 30, 12, true]);
  p.api.setPut(() => { throw new Error('the same html is not drawn again'); });
  p.api.putComposer(box, html('attachments row'));
  // the code it rests on: put() drops every attribute the html lacks, so the composer html never carries a style
  assert.match(APP, /for \(const \{ name \} of \[\.\.\.a\.attributes\]\) if \(!b\.hasAttribute\(name\)/);
  assert.match(pick('composeBox'), /<textarea id="chatText" rows="1" name="search-message" \$\{NOFILL\} aria-label="Message"/);
  for (const f of ['syncRoom', 'syncRnd']) assert.match(pick(f), /putComposer\(box, html\);/, `${f} draws its composer through putComposer`);
});

// S5a, S6a (F135, F136), C1 (F133): the CSS, read by its media blocks.
const CSS = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
/** Each `@media (...) { ... }` block of app.css: [condition, body]. */
function mediaBlocks(css) {
  const out = [];
  for (const m of css.matchAll(/@media ([^{]+)\{/g)) {
    let d = 1;
    let j = m.index + m[0].length;
    for (; j < css.length && d; j++) { if (css[j] === '{') d += 1; else if (css[j] === '}') d -= 1; }
    out.push([m[1].trim(), css.slice(m.index + m[0].length, j - 1)]);
  }
  return out;
}
const outside = (css) => { let s = css; for (const m of css.matchAll(/@media [^{]+\{/g)) { const b = mediaBlocks(css.slice(m.index))[0]; s = s.replace(`@media ${b[0]} {${b[1]}}`, ''); } return s; };

test('S5a, S6a: under 820 px (the 819.98 px block) the menu is a sheet 8 px from each side, opening upward, entries 44 x 44 and whole', () => {
  const under = mediaBlocks(CSS).filter(([c, b]) => c === '(max-width: 819.98px)' && /\.sendmenu/.test(b));
  assert.equal(under.length, 1, 'one block holds the sheet');
  const b = under[0][1];
  assert.match(b, /\.composer \{ position: relative; \}/, 'placed over the composer');
  assert.match(b, /\.crow, \.split \{ position: static; \}/);
  assert.match(b, /\.sendmenu \{ position: absolute; left: 8px; right: 8px; width: auto; bottom: calc\(100% \+ 4px\); \}/, 'full width minus 16 px, upward');
  assert.match(b, /\.smi \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(b, /\.smi > \.ell \{ white-space: normal; overflow: visible; text-overflow: clip;/, 'a long entry wraps, never an ellipsis');
  assert.match(b, /\.sml \{ max-height: calc\(8 \* 44px\); \}/);
  for (const [c, body] of mediaBlocks(CSS)) if (c === '(max-width: 479.98px)') assert.doesNotMatch(body, /\.sendmenu|\.smi\b|\.sml\b/, '480 px is no edge for the menu any more');
  // 820 px and up: the 1.3.0 popover, entries 40 px
  const top = outside(CSS);
  assert.match(top, /^\.sendmenu \{[^}]*right: 0; bottom: calc\(100% \+ 8px\);[^}]*width: 280px;/m);
  assert.match(top, /^\.smi \{[^}]*min-height: 40px;/m);
  assert.ok(mediaBlocks(CSS).every(([c, body]) => !/\.sendmenu \{|\.smi \{/.test(body) || c === '(max-width: 819.98px)'), 'no other width changes them');
});

test('C1 (CSS): no comment about .rmbar; the glow keyframes comment names .step; .split .sp-send sets its padding once', () => {
  assert.doesNotMatch(CSS, /rmbar/);
  const at = CSS.indexOf('@keyframes glow');
  const comment = CSS.slice(CSS.lastIndexOf('/*', at), at);
  assert.match(comment, /\.step/);
  assert.ok(CSS.indexOf('animation: glow') > 0 && /\.step\[data-state="now"\]::after \{[^}]*animation: glow/.test(CSS), 'the keyframes serve .step');
  const pads = [...CSS.matchAll(/\.split \.sp-send \{[^}]*padding/g)];
  assert.equal(pads.length, 1, '.split .sp-send padding once');
});
