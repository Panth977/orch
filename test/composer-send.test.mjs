// 1.3.0 composer (knowledge/releases/1.3.0/composer.html): S1 one press sends once, S3 the box grows, S4 one row with
// a split Send button, S5 the target menu, S7 offline. The page's own functions are read out of web/app.js and run in
// a vm with the real outbox (web/outbox.js) and a stand-in engine that applies a client id once, as lib/server.mjs
// once() does. Time runs 20 times faster than the page asks (setTimeout scaled), so the 3 s and 4 s cases stay short.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
const OUTBOX = fs.readFileSync(path.join(WEB, 'outbox.js'), 'utf8');
const SPEED = 20;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms / SPEED));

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

/** A stand-in engine: chat.send and rnd.send, each client id applied once; it answers after `delay` ms (page time). */
function engine({ delay = 0 } = {}) {
  const e = { chat: [], rnd: [], cids: new Map(), calls: [], up: true, delay };
  e.fetch = async (url, o) => {
    if (!e.up) throw new TypeError('Failed to fetch');
    if (e.delay) await wait(e.delay);
    const body = JSON.parse(o.body);
    e.calls.push(body);
    let out;
    if (e.cids.has(body.cid)) out = { ok: true, result: e.cids.get(body.cid), duplicate: true };
    else {
      const a = body.args;
      const id = `C${e.chat.length + e.rnd.length + 1}`;
      const m = { id, at: new Date().toISOString(), from: 'owner', text: a.text, attachments: a.attachments ?? [], ...(a.to ? { to: a.to } : {}), ...(a.kind ? { kind: a.kind } : {}) };
      if (body.name === 'rnd.send') { e.rnd.push(m); out = { ok: true, result: { session: a.session ?? 'R1', message: id } }; }
      else { e.chat.push(m); out = { ok: true, result: m }; }
      e.cids.set(body.cid, out.result);
    }
    return { ok: true, status: 200, redirected: false, url, headers: { get: () => 'application/json' }, json: async () => out };
  };
  return e;
}

/** One open page: the real outbox over `store` (shared across a reload), the page's send path, its rows. */
function page(eng, { store = null, route = ['chat'], talks = [], reqs, offline = false, stale = false, nowOffset = () => 0 } = {}) {
  const toasts = [];
  const box = { id: 'chatText', value: '', style: {}, scrollHeight: 40, scrollTop: 0, selectionEnd: 0, focus() { ctx.focused = 'chatText'; } };
  const ctx = {
    console, URL, JSON, Math, Date, Promise, Map, Set, Array, Object, String, Number, Blob: class { constructor(p, o) { this.parts = p; this.type = o?.type; } },
    setTimeout: (f, ms) => setTimeout(f, (ms ?? 0) / SPEED), clearTimeout, setInterval: () => 0, clearInterval: () => {},
    DEMO: false, HOME: false, BASE: '', PROJ: 'proja', NEEDS: 'This needs the engine.',
    ui: { route, attach: [], rec: null, pick: null, sendMenu: false, sendBusy: false, offline, outbox: [], obSig: '[]', sentAns: {}, dropped: new Set(), sentMsg: new Map(), started: true },
    data: { project: { name: 'Alpha' }, state: { chat: eng.chat, talks, agents: [], rnd: { sessions: [{ id: 'R1', messages: eng.rnd }] } }, ...(reqs ? { openRequests: reqs } : {}), ...(stale ? { stale: true } : {}) },
    toast: (t, ms) => toasts.push([t, ms ?? 2800]), render: () => { ctx.renders = (ctx.renders ?? 0) + 1; }, strip: () => {}, schedule: () => {}, cmd: async () => null,
    SETUP: () => false, rndCur: () => (route[0] === 'rnd' ? { id: 'R1' } : null),
    openTalks: () => talks.filter((t) => t.status === 'open'),
    upload: async (a) => { a.path = `/inbox/${a.name}`; },
    getComputedStyle: () => ({ borderTopWidth: '1px', borderBottomWidth: '1px' }),
    window: { visualViewport: { height: 900 }, innerHeight: 900, isSecureContext: true },
    $: (s) => (s === '#chatText' ? box : s === '#chatlog' ? { scrollHeight: 1000, scrollTop: 0, clientHeight: 400 } : null),
    box, toasts,
  };
  vm.createContext(ctx);
  vm.runInContext(OUTBOX, ctx);
  ctx.OB = ctx.OrchOutbox.create({ store: store ?? ctx.OrchOutbox.memoryStore(), fetch: eng.fetch, now: () => Date.now() + nowOffset() });
  ctx.OB.wake = () => { ctx.woke = (ctx.woke ?? 0) + 1; };
  const names = ['esc', 'hhmm', 'refusalText', 'OLD_OWNER', 'isMe', 'actorOf', 'P', 'pname', 'ONE', 'short', 'NOFILL', 'UP', 'BRIDGED', 'obId', 'obKind', 'obReason', 'obBad',
    'SEND_GROUPS', 'sendTargets', 'sendDefault', 'payloadReqs', 'sendTarget', 'sendMenu', 'composeBox', 'composer', 'post', 'withTranscripts', 'obLanded', 'obCopy', 'obSettle', 'waiting', 'outboxLoad', 'growBox', 'recStopped', 'composeSend'];
  vm.runInContext(`let skew = 0; const recBar = () => ''; const attChip = () => ''; const ATT_IC = new Proxy({}, { get: () => '<svg></svg>' });\n${names.map(pick).join('\n')}\n${obOn()}\nglobalThis.api = { sendTargets, sendTarget, composeBox, composer, composeSend, waiting, outboxLoad, growBox, recStopped };`, ctx);
  const api = ctx.api;
  /** What the thread shows for the owner's chat.send messages: sent rows from the state, then waiting rows. */
  const rows = () => [...eng.chat.map((m) => ['sent', m.text]), ...api.waiting((x) => x.name === 'chat.send').map((x) => ['waiting', x.args.text])];
  const press = (text) => { if (text != null) box.value = text; return api.composeSend(); };
  return { ctx, api, box, toasts, rows, press, store: null };
}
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
  assert.match(p.api.composer(), /id="sendBtn" type="button" disabled>Send</, 'drawn off, so a redraw cannot turn it on');
  assert.equal(p.box.value, '', 'the box empties at the press');
  assert.equal(p.ctx.focused, 'chatText', 'and keeps the focus');
  assert.equal(await p.press('one'), false, 'typed again in flight: not sent');
  await first;
  assert.equal(p.ctx.ui.sendBusy, false);
  assert.doesNotMatch(p.api.composer(), /disabled>Send</);
  assert.equal(count(eng, 'one'), 1);
});

test('S1: the engine answers after 4 s: one "Waiting to send" row that turns into one sent row, never two', async () => {
  const eng = engine({ delay: 4000 });
  const p = page(eng);
  const seen = [];
  const sending = p.press('slow one');
  const t0 = Date.now();
  while (Date.now() - t0 < 6000 / SPEED) { await p.api.outboxLoad(); seen.push(JSON.stringify(p.rows())); await wait(100); }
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
  await b.ctx.OB.flush();
  await b.api.outboxLoad();
  assert.equal(count(eng, 'reloaded'), 1);
  assert.deepEqual(b.rows(), [['sent', 'reloaded']]);
  assert.equal((await b.ctx.OB.list()).length, 0);
});

test('S1: a row sent by the service worker, still in the page list, never shows beside its sent copy', async () => {
  const eng = engine();
  const p = page(eng);
  eng.chat.push({ id: 'C9', at: new Date().toISOString(), from: 'owner', text: 'by the sw' });
  p.ctx.ui.outbox = [{ id: 'c-x', cid: 'c-x', kind: 'chat.send', name: 'chat.send', base: '', args: { text: 'by the sw' }, status: 'sending', tries: 1, at: new Date().toISOString() }];
  assert.deepEqual(p.rows(), [['sent', 'by the sw']]);
  p.ctx.ui.outbox[0].tries = 0; p.ctx.ui.outbox[0].status = 'waiting'; // never tried: a second message with the same words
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
  const rec = { mimeType: 'audio/webm', stop() { p.ctx.stops = (p.ctx.stops ?? 0) + 1; setTimeout(() => p.api.recStopped(p.ctx.ui.rec, rec, ['x']), 5); } };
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
  p.ctx.ui.pick = 'lead:bug'; await p.press('a bug');
  p.ctx.ui.pick = 'room:A187'; await p.press('to the dev');
  p.ctx.ui.pick = 'req:A51'; await p.press('add this');
  p.ctx.ui.pick = 'room:A99'; await p.press('nobody'); // not in the payload: the default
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
  await p.press('ok');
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
  const rec = { stop() { setTimeout(() => q.api.recStopped(q.ctx.ui.rec, rec, []), 5); } };
  q.ctx.ui.rec = { rec, stream: { getTracks: () => [] }, chunks: [], tick: 0 };
  q.box.value = 'no audio came';
  await q.press();
  await wait(1000);
  assert.equal(count(eng, 'no audio came'), 1);
});
