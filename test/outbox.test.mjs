// The outbox (web/outbox.js): messages and form answers wait on the device, go out in order, each applied once,
// and the page is told only when the list really changed (1.0.0 ST4: an empty flush every 10 s once rebuilt the
// whole view and reloaded every video in it).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { once } from '../lib/server.mjs';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'outbox.js'), 'utf8');

/** Loads web/outbox.js as the page or the service worker would, in its own global. */
function load(extra = {}) {
  const g = { console, Date, Math, JSON, Promise, Map, Set, Error, URL, setTimeout, clearTimeout, setInterval: () => 0, encodeURIComponent, ...extra };
  vm.createContext(g);
  vm.runInContext(SRC, g);
  return g;
}

/** A stand-in engine: /api/cmd applies each client id once (the real once()), or is away, or refuses. */
function engine() {
  const e = { state: {}, up: false, refuse: null, lose: false, calls: [], applied: [] };
  e.fetch = async (url, opts = {}) => {
    e.calls.push(url);
    if (!e.up) throw new TypeError('Failed to fetch');
    const body = JSON.parse(opts.body);
    const no = e.refuse && e.refuse(body); // a reason, or { error, at } as the engine sends it since 1.2.0 (I6)
    if (no) return new Response(JSON.stringify(typeof no === 'object' ? no : { error: no }), { status: 400, headers: { 'content-type': 'application/json' } });
    const out = once(e.state, body.cid, () => { e.applied.push({ name: body.name, args: body.args }); return { id: `M${e.applied.length}` }; });
    if (e.lose) { e.lose = false; throw new TypeError('connection reset'); } // the engine applied it, the answer was lost
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return e;
}

/** Values from the script's own global, as plain values of this one (deepEqual compares prototypes). */
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
function outbox(e, store) {
  const g = load();
  const raw = g.OrchOutbox.create({ store: store ?? g.OrchOutbox.memoryStore(), fetch: e.fetch });
  const box = { ...raw, list: async () => plain(await raw.list()), put: async (x) => plain(await raw.put(x)) };
  const told = [];
  box.on((x) => told.push(plain(x)));
  return { box, told };
}
const settle = () => new Promise((ok) => setTimeout(ok, 20));

test('an empty flush tells the page nothing, however often it runs', async () => {
  const e = engine();
  const { box, told } = outbox(e);
  for (let i = 0; i < 6; i++) await box.flush(); // one minute of 10 s flushes
  e.up = true;
  for (let i = 0; i < 6; i++) await box.flush();
  assert.equal(told.length, 0);
  assert.equal(e.calls.length, 0);
});

test('the page: the 10 s timer, the network coming back and the page shown again redraw nothing', async () => {
  const timers = [];
  const on = { window: {}, document: {} };
  const g = load({
    window: { addEventListener: (k, f) => { on.window[k] = f; } },
    document: { hidden: false, addEventListener: (k, f) => { on.document[k] = f; } },
    navigator: {},
    location: { pathname: '/' },
    setInterval: (f, ms) => { timers.push({ f, ms }); return timers.length; },
    fetch: async () => { throw new TypeError('Failed to fetch'); },
  });
  let told = 0;
  g.OrchOutbox.on(() => { told += 1; });
  assert.ok(timers.some((t) => t.ms === 10_000), 'a 10 s flush');
  for (let i = 0; i < 3; i++) {
    for (const t of timers) t.f();
    on.window.online();
    on.document.visibilitychange();
    await settle();
  }
  assert.equal(told, 0);
});

test('a message queued offline reports twice: waiting, then sent', async () => {
  const e = engine();
  const { box, told } = outbox(e);
  const item = await box.put({ base: '/p/a', kind: 'chat.send', args: { text: 'ship it tonight' } });
  assert.equal(item.status, 'waiting');
  assert.ok(item.id && item.id === item.cid);
  await settle();
  for (let i = 0; i < 4; i++) await box.flush(); // the engine is still away: nothing to tell
  assert.equal(told.length, 1);
  assert.equal(told[0].item.status, 'waiting');
  assert.equal(told[0].item.args.text, 'ship it tonight');
  e.up = true;
  await box.flush();
  await box.flush();
  assert.equal(told.length, 2);
  assert.equal(told[1].sent.id, item.id);
  assert.deepEqual(told[1].result, { id: 'M1' });
  assert.deepEqual(await box.list(), []);
  assert.equal(e.applied.length, 1);
});

test('entries go out in the order they were made; a scope that cannot send keeps the rest of its line waiting', async () => {
  const e = engine();
  const { box } = outbox(e);
  await box.put({ base: '/p/a', kind: 'chat.send', args: { text: 'one' } });
  await box.put({ base: '/p/a', kind: 'question.answer', args: { id: 'Q1', answers: { a: 'Short' } } });
  await box.put({ base: '/p/a', kind: 'rnd.send', args: { text: 'three' } });
  await settle();
  const l = await box.list();
  assert.deepEqual(l.map((x) => x.kind), ['chat.send', 'question.answer', 'rnd.send']);
  assert.ok(l.every((x) => x.status === 'waiting'));
  e.calls.length = 0;
  await box.flush();
  assert.equal(e.calls.length, 1, 'the first one failed: the others of that scope wait behind it');
  e.up = true;
  await box.flush();
  assert.deepEqual(e.applied.map((x) => x.name), ['chat.send', 'question.answer', 'rnd.send']);
  assert.deepEqual(e.applied[1].args, { id: 'Q1', answers: { a: 'Short' } });
});

test('a form answer whose reply was lost is sent again and applied once', async () => {
  const e = engine();
  const { box, told } = outbox(e);
  e.up = true;
  e.lose = true;
  await box.put({ base: '/p/a', kind: 'question.answer', args: { id: 'Q2', answers: { cap: '500 MB' } } });
  await settle();
  assert.equal(e.applied.length, 1);
  assert.equal((await box.list())[0].status, 'waiting', 'a lost answer is "try later", not a refusal');
  await box.flush();
  assert.deepEqual(await box.list(), []);
  assert.equal(e.applied.length, 1, 'answered once');
  assert.equal(e.calls.length, 2);
  assert.deepEqual(told.map((x) => (x.sent ? 'sent' : x.item.status)), ['waiting', 'sent']);
});

test('a refused form answer keeps the engine reason, is not sent again by itself, and can be discarded', async () => {
  const e = engine();
  const { box, told } = outbox(e);
  const reason = 'This question was already settled with the recommended answers at 18:03.';
  e.refuse = (b) => (b.name === 'question.answer' ? reason : null);
  const a = await box.put({ base: '/p/a', kind: 'question.answer', args: { id: 'Q3', answers: { phone: 'Sheet' } } });
  const m = await box.put({ base: '/p/a', kind: 'chat.send', args: { text: 'after the form' } });
  await settle();
  await box.flush(); // the 10 s flush meanwhile
  e.up = true;
  await box.flush();
  const l = await box.list();
  assert.equal(l.length, 1);
  assert.equal(l[0].id, a.id);
  assert.equal(l[0].status, 'not-delivered');
  assert.equal(l[0].reason, reason);
  assert.equal(l[0].error, reason, 'the first outbox name for it, for a page of either age');
  assert.deepEqual(e.applied.map((x) => x.args.text), ['after the form'], 'a refusal does not hold up the next entry');
  const calls = e.calls.length;
  const n = told.length;
  for (let i = 0; i < 3; i++) await box.flush();
  assert.equal(e.calls.length, calls, 'never sent again by itself');
  assert.equal(told.length, n, 'nothing changed, nothing told');
  assert.ok(told.some((x) => x.item?.status === 'not-delivered' && x.item.reason === reason));
  assert.ok(told.some((x) => x.sent?.id === m.id));
  await box.discard(a.id);
  assert.deepEqual(await box.list(), []);
  assert.equal(told.length, n + 1);
  await box.discard(a.id); // already gone: nothing to tell
  assert.equal(told.length, n + 1);
});

test('retry sends a refused entry again only when the owner asks', async () => {
  const e = engine();
  const { box } = outbox(e);
  e.up = true;
  let no = true;
  e.refuse = () => (no ? 'Thread deleted' : null);
  const a = await box.put({ base: '', kind: 'rnd.send', args: { text: 'hi' } });
  await settle();
  assert.equal((await box.list())[0].status, 'not-delivered');
  no = false;
  await box.retry(a.id);
  await settle();
  assert.deepEqual(await box.list(), []);
  assert.equal(e.applied.length, 1);
});

test('entries the first outbox saved are kept, read as waiting, and sent', async () => {
  const e = engine();
  const g = load();
  const store = g.OrchOutbox.memoryStore();
  await store.put({ cid: 'c-old1', seq: 1, base: '/p/a', name: 'chat.send', args: { text: 'old one' }, files: [], at: '2026-12-20T10:00:00Z', tries: 2, error: null });
  await store.put({ cid: 'c-old2', seq: 2, base: '/p/a', name: 'rnd.send', args: { text: 'old refused' }, files: [], at: '2026-12-20T10:01:00Z', tries: 1, error: 'no such thread' });
  const { box } = outbox(e, store);
  const l = await box.list();
  assert.deepEqual(l.map((x) => [x.id, x.kind, x.status, x.reason]), [['c-old1', 'chat.send', 'waiting', null], ['c-old2', 'rnd.send', 'not-delivered', 'no such thread']]);
  e.up = true;
  await box.flush();
  assert.deepEqual(e.applied.map((x) => x.args.text), ['old one']);
  assert.deepEqual((await box.list()).map((x) => x.id), ['c-old2']);
});

test('the old page calls still work: put with name, drop', async () => {
  const e = engine();
  const { box } = outbox(e);
  const a = await box.put({ base: '/p/a', name: 'chat.send', args: { text: 'x' } });
  assert.equal(a.kind, 'chat.send');
  await box.drop(a.cid);
  assert.deepEqual(await box.list(), []);
  await assert.rejects(box.put({ base: '/p/a', kind: 'project.edit', args: {} }), /does not keep project.edit/);
});

test('an answer that is not the engine (a captive portal page) is "try later", and a file attached offline is kept', async () => {
  const g = load();
  const store = g.OrchOutbox.memoryStore();
  let portal = true;
  const sent = [];
  const fetch = async (url, opts) => {
    sent.push(url);
    if (portal) return new Response('<html>Log in to the hotel Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (url.includes('/api/upload')) return new Response(JSON.stringify({ path: 'inbox/1-a.png' }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: JSON.parse(opts.body).args }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const box = g.OrchOutbox.create({ store, fetch });
  await box.put({ base: '/p/a', kind: 'chat.send', args: { text: 'with a picture' }, files: [{ name: 'a.png', blob: 'bytes' }] });
  await settle();
  await box.put({ base: '/p/b', kind: 'question.answer', args: { question: 'Q1', answers: { a: 'Short' } } });
  await settle();
  const l = plain(await box.list());
  assert.deepEqual(l.map((x) => x.status), ['waiting', 'waiting'], 'never refused by a page that is not orch');
  assert.equal(l[0].files[0].blob, 'bytes', 'the file is still there to upload');
  portal = false;
  await box.flush();
  assert.deepEqual(plain(await box.list()), []);
});

test('the page and the service worker share one outbox: a discard in one is never sent or written back by the other', async () => {
  const g = load();
  const store = g.OrchOutbox.memoryStore();
  let release;
  const gate = new Promise((ok) => { release = ok; });
  const applied = [];
  const fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    if (b.args.text === 'one') await gate; // the service worker is in the middle of sending "one"
    applied.push(b.args.text);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const down = async () => { throw new TypeError('offline'); };
  const page = g.OrchOutbox.create({ store, fetch: down });
  const sw = g.OrchOutbox.create({ store, fetch });
  await page.put({ base: '/p/a', kind: 'chat.send', args: { text: 'one' } });
  const two = await page.put({ base: '/p/a', kind: 'chat.send', args: { text: 'two' } });
  await settle();
  const sending = sw.flush();
  await settle();
  await page.discard(two.id);
  release();
  await sending;
  assert.deepEqual(applied, ['one']);
  assert.deepEqual(plain(await page.list()), []);
});

test('flush asked during a flush resolves only after the round that sends the new entry', async () => {
  const e = engine();
  const { box } = outbox(e);
  e.up = true;
  const first = box.flush();
  await box.put({ base: '/p/a', kind: 'chat.send', args: { text: 'late' } });
  await box.flush();
  await first;
  assert.deepEqual(e.applied.map((x) => x.args.text), ['late']);
  assert.deepEqual(await box.list(), []);
});

// ── 1.1.0 S9: one progress message between web/sw.js and the page ──
const SW = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'sw.js'), 'utf8');
const SETTINGS = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'settings.js'), 'utf8');

test('S9: web/sw.js makes its save progress with OrchOutbox.sw and replies { type, id, ...note }', () => {
  assert.match(SW, /const reply = \(x\) => \{ const to = e\.ports\?\.\[0\] \?\? e\.source; try \{ to\?\.postMessage\(\{ type: m\.type, id: m\.id \?\? null, \.\.\.x \}\); \} catch \{\} \};/);
  assert.match(SW, /tell\(note\.saveNote\(0, of\)\);/);
  assert.match(SW, /tell\(note\.saveNote\(done, of\)\);/);
  assert.match(SW, /tell\(note\.saveDone\(done, of, at\)\);/);
  assert.match(SW, /const note = self\.OrchOutbox\?\.sw \?\?/);
  const { sw } = load().OrchOutbox;
  assert.deepEqual(plain(sw.saveNote(1, 2)), { done: 1, of: 2, saving: true });
  assert.deepEqual(plain(sw.saveDone(2, 2, 'T')), { done: 2, of: 2, lastFullSave: 'T', saving: false });
  assert.deepEqual(plain(sw.progressOf({ type: 'orch:save-all', id: null, ...sw.saveNote(0, 2) })), { done: 0, of: 2 });
  assert.equal(sw.progressOf({ type: 'orch:save-all', id: null, ...sw.saveDone(2, 2, 'T') }), null, 'the last answer is not progress');
  assert.equal(sw.progressOf({ type: 'progress', done: 1, of: 2 }), null, 'the shape 1.0.x swAsk waited for is not one sw.js sends');
  assert.equal(sw.progressOf({ saving: true, done: '1', of: 2 }), null, 'counts are whole numbers');
  assert.equal(sw.progressOf(null), null);
});

test('S9b: Save everything now reads the progress as sw.js sends it: Saving 0 of 2, 1 of 2, 2 of 2, then done', async () => {
  const g = load({ MessageChannel, isSecureContext: true });
  const note = g.OrchOutbox.sw;
  const at = '2026-12-25T17:42:00.000Z';
  // The service worker's side, as web/sw.js does it: saveAll() tells every watcher, reply() adds type and id.
  const worker = {
    postMessage(m, [port]) {
      const reply = (x) => port.postMessage({ type: m.type, id: m.id ?? null, ...x });
      if (m.type === 'orch:usage') return reply({ textBytes: 0, mediaBytes: 0, mediaItems: 0, lastFullSave: at, cap: 500 * 1048576 });
      if (m.type === 'orch:save-all') { const of = 2; reply(note.saveNote(0, of)); reply(note.saveNote(1, of)); reply(note.saveNote(2, of)); reply(note.saveDone(2, of, at)); }
    },
  };
  g.navigator = { serviceWorker: { controller: worker, ready: Promise.resolve({ active: worker }) } };
  vm.runInContext(SETTINGS, g);
  const t = g.orchSettings._t;
  const seen = [];
  const box = { querySelector: (q) => (q === '[data-osoffline]' ? {} : null) };
  const ctx = { offline: false, put: () => { seen.push(t.st.busy); } };
  await t.act(box, ctx, 'save-all');
  await new Promise((ok) => setTimeout(ok, 50));
  const busy = seen.filter((x, i) => x !== seen[i - 1]);
  assert.deepEqual(busy, ['Saving...', 'Saving 0 of 2 projects', 'Saving 1 of 2 projects', 'Saving 2 of 2 projects', '']);
  assert.equal(t.st.usage.lastFullSave, at);
  assert.equal(t.st.swErr, '');
});

// X6: the toast after Send answers says "Answers sent; the agent carries on." only once the engine has the answer;
// an answer that went to the outbox says "Answers waiting to send", like its card (web/app.js answerToast).
test('X6: whenSent is waiting while the engine is away, sent once the engine applied it, the reason if refused', async () => {
  const e = engine();
  const { box } = outbox(e);
  const a = await box.put({ base: '/p/a', kind: 'question.answer', args: { id: 'Q1', answers: { a: 'Rail' } } });
  await settle();
  assert.equal(plain(await box.whenSent(a.id, 30)), 'waiting', 'offline: no answer within the wait');
  e.up = true;
  const p = box.whenSent(a.id, 2000);
  await box.flush();
  assert.equal(plain(await p), 'sent', 'the engine confirmed it');
  assert.equal(plain(await box.whenSent(a.id, 2000)), 'sent', 'asked after it went out: gone from the store is sent');
  e.refuse = () => ({ error: 'This question was already settled at 18:03.', at: '2026-12-25T18:03:00.000Z' });
  const b = await box.put({ base: '/p/a', kind: 'question.answer', args: { id: 'Q2', answers: { a: 'Wide' } } });
  const q = box.whenSent(b.id, 2000);
  await box.flush();
  const out = plain(await q);
  assert.equal(out.error, 'This question was already settled at 18:03.');
  assert.equal(out.at, '2026-12-25T18:03:00.000Z', 'the refusal keeps when it happened, for the reader\'s own clock (X7)');
  assert.equal((await box.list())[0].reason_at, '2026-12-25T18:03:00.000Z', 'kept on the entry for its Not delivered line');
});
