// The R&D message card and the delivered line on the page (web/leadmsg.js, release 1.2.0 R2 to R4). The page has no
// test browser in `npm test`, so the file runs in a vm with a stand-in window; the actions go through the component's
// own click and input listeners on a stand-in root (no DOM: the card redraw is skipped, card() is read again).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const SRC = fs.readFileSync(path.join(WEB, 'leadmsg.js'), 'utf8');
const CSS = fs.readFileSync(path.join(WEB, 'leadmsg.css'), 'utf8');

function load() {
  const window = {};
  vm.runInNewContext(SRC, { window, Date, Math, String, Number, Object, Array, Map, WeakMap, RegExp, JSON, Promise });
  return window.orchLeadMsg;
}
// Times as the test's own clock reads them (the browser's time zone on the page).
const at = (h, m) => new Date(2026, 11, 25, h, m).toISOString();
const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const NAMES = { projA: 'Alpha', projB: 'Beta' };
function ctxOf(over = {}) {
  const calls = [];
  const ctx = {
    self: 'projA', name: (id) => NAMES[id] ?? id, archived: () => false, online: () => true, chips: null, hhmm,
    cmd: async (name, args) => { calls.push({ name, args }); return { ok: true }; }, render: () => {}, ...over,
  };
  return { ctx, calls };
}
const msg = (over = {}) => ({
  id: 'RM3', thread: 'th1', agent: 'R9', to: 'projB', kind: 'feature', text: 'The offline cache drops the newest video first;\nit should drop the oldest.',
  files: [], status: 'waiting', at: at(18, 4), decidedAt: null, reason: null, edited: false, original: null, deliveredAs: null, ...over,
});
/** The text a person reads: tags dropped, entities read back. */
const plain = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const buttons = (h) => [...h.matchAll(/<button[^>]*data-lm-act="([^"]+)"[^>]*>([^<]*)<\/button>/g)].map((m) => ({ act: m[1], label: m[2], off: /\sdisabled/.test(m[0]) }));

/** A stand-in root: bind() puts its listeners here; click(act) and type(field, value) fire them. */
function rootOf() {
  const on = {};
  return {
    on,
    addEventListener: (t, f) => { (on[t] ??= []).push(f); },
    click(id, act, v = null) {
      const b = { disabled: false, getAttribute: (n) => ({ 'data-lm': id, 'data-lm-act': act, 'data-v': v })[n] ?? null };
      for (const f of on.click ?? []) f({ target: { closest: (s) => (s === '[data-lm-act]' ? b : null) }, preventDefault() {} });
    },
    type(id, field, value) {
      const el = { value, getAttribute: (n) => ({ 'data-lm': id, 'data-lm-in': field })[n] ?? null };
      for (const f of on.input ?? []) f({ target: { closest: (s) => (s === '[data-lm-in]' ? el : null) } });
    },
  };
}
const tick = () => new Promise((r) => setImmediate(r));

test('waiting card: title, waiting chip, the quote with its line breaks, the time and three buttons', () => {
  const L = load();
  const { ctx } = ctxOf();
  const h = L.card(msg(), ctx);
  assert.match(plain(h), /^RM3 to Beta's Lead room · Feature Waiting for you/);
  assert.match(h, /<blockquote class="lm-text">The offline cache drops the newest video first;\nit should drop the oldest.<\/blockquote>/);
  assert.match(h, /white-space|lm-text/);
  assert.match(CSS, /\.lm-text \{[^}]*white-space: pre-wrap/);
  assert.match(h, /<div class="lm-meta">18:04<\/div>/);
  assert.deepEqual(buttons(h).map((b) => b.label), ['Approve', 'Edit', 'Reject']);
  assert.ok(buttons(h).every((b) => !b.off));
  assert.doesNotMatch(h, /Needs orch to be running/);
});

test('Bug kind and own project: "this project\'s Lead room"', () => {
  const L = load();
  const { ctx } = ctxOf();
  assert.match(plain(L.card(msg({ kind: 'bug' }), ctx)), /^RM3 to Beta's Lead room · Bug/);
  assert.match(plain(L.card(msg({ to: 'projA' }), ctx)), /^RM3 to this project's Lead room · Feature/);
});

test('files go through ctx.chips with one key per message; without it, plain names', () => {
  const L = load();
  const seen = [];
  const { ctx } = ctxOf({ chips: (atts, key) => { seen.push([atts.length, key]); return '<span class="chip">x</span>'; } });
  const files = [{ name: 'cache-order.png', url: '/p/projA/media/cache-order.png', bytes: 2048, kind: 'image' }];
  assert.match(L.card(msg({ files }), ctx), /<div class="lm-files"><span class="chip">x<\/span><\/div>/);
  assert.deepEqual(seen, [[1, 'lm-RM3']]);
  const bare = ctxOf().ctx;
  assert.match(L.card(msg({ files: ['cache-order.png', { name: 'b.txt' }] }), bare), /<span>cache-order.png<\/span><span>b.txt<\/span>/);
});

test('sent: green chip "Sent to Beta · 18:06 · C51" linking to the target room message', () => {
  const L = load();
  const { ctx } = ctxOf();
  const h = L.card(msg({ status: 'sent', decidedAt: at(18, 6), deliveredAs: 'C51' }), ctx);
  assert.match(h, /<a class="lm-chip lm-sent"[^>]*href="\/p\/projB\/#\/chat\/C51">Sent to Beta · 18:06 · C51<\/a>/);
  assert.match(h, /data-s="sent"/);
  assert.equal(buttons(h).length, 0);
  assert.doesNotMatch(h, /Show what R&amp;D wrote/);
});

test('sent edited: "Sent to Beta · 18:07 · edited by You" and the original behind "Show what R&D wrote"', () => {
  const L = load();
  const { ctx } = ctxOf();
  const h = L.card(msg({ status: 'sent', decidedAt: at(18, 7), deliveredAs: 'C52', edited: true, text: 'Drop the oldest video first.', original: 'R&D first words' }), ctx);
  assert.match(h, />Sent to Beta · 18:07 · edited by You</);
  assert.match(h, /<details class="lm-orig"><summary>Show what R&amp;D wrote<\/summary><blockquote class="lm-text lm-was">R&amp;D first words<\/blockquote><\/details>/);
  assert.match(h, /<blockquote class="lm-text">Drop the oldest video first.<\/blockquote>/);
});

test('rejected: grey chip "Rejected · 18:08", the reason under it, none without one', () => {
  const L = load();
  const { ctx } = ctxOf();
  const h = L.card(msg({ status: 'rejected', decidedAt: at(18, 8), reason: 'Already planned for 1.3.0.' }), ctx);
  assert.match(h, /<span class="lm-chip lm-rej"[^>]*>Rejected · 18:08<\/span>/);
  assert.match(h, /<div class="lm-reason">Already planned for 1.3.0.<\/div>/);
  assert.match(h, /data-s="rejected"/);
  const n = L.card(msg({ status: 'rejected', decidedAt: at(18, 8), reason: null }), ctx);
  assert.match(n, />Rejected · 18:08</);
  assert.doesNotMatch(n, /lm-reason/);
  assert.equal(buttons(n).length, 0);
  // the colours: waiting accent, sent ok, rejected muted
  assert.match(CSS, /\.lm-wait \{ color: var\(--accent\)/);
  assert.match(CSS, /\.lm-sent \{ color: var\(--ok\)/);
  assert.match(CSS, /\.lm-rej \{ color: var\(--muted/);
});

test('archived target: the text and only Reject; an Approve refused as archived turns the card the same', async () => {
  const L = load();
  const { ctx } = ctxOf({ archived: (id) => id === 'projB' });
  const h = L.card(msg(), ctx);
  assert.match(h, /Beta is archived; the message cannot be delivered\./);
  assert.deepEqual(buttons(h).map((b) => b.label), ['Reject']);
  // archived after the page drew it: the engine refuses
  const L2 = load();
  const c2 = ctxOf({ cmd: async () => { throw { error: 'Beta is archived; the message cannot be delivered.' }; } });
  const root = rootOf();
  L2.card(msg(), c2.ctx);
  L2.bind(root, c2.ctx);
  root.click('RM3', 'approve');
  await tick();
  const after = L2.card(msg(), c2.ctx);
  assert.equal((after.match(/is archived; the message cannot be delivered/g) ?? []).length, 1);
  assert.deepEqual(buttons(after).map((b) => b.label), ['Reject']);
});

test('offline: every button disabled with "Needs orch to be running", and cmd is never called', async () => {
  const L = load();
  const { ctx, calls } = ctxOf({ online: () => false });
  const h = L.card(msg(), ctx);
  assert.deepEqual(buttons(h).map((b) => [b.label, b.off]), [['Approve', true], ['Edit', true], ['Reject', true]]);
  assert.match(h, /<div class="lm-off">Needs orch to be running<\/div>/);
  const root = rootOf();
  L.bind(root, ctx);
  for (const a of ['approve', 'edit', 'reject', 'send-edit', 'send-reject']) root.click('RM3', a);
  await tick();
  assert.equal(calls.length, 0);
  assert.match(L.card(msg(), ctx), /Approve<\/button>/); // still the plain card: no edit or reason opened
});

test('Approve sends lead.approve { id } once with one cid; a double click is the same decision', async () => {
  const L = load();
  let release;
  const calls = [];
  const { ctx } = ctxOf({ cmd: (name, args) => { calls.push({ name, args }); return new Promise((r) => { release = r; }); } });
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  L.bind(root, ctx); // bound again after a render: still one listener
  assert.equal(root.on.click.length, 1);
  root.click('RM3', 'approve');
  root.click('RM3', 'approve');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'lead.approve');
  assert.equal(calls[0].args.id, 'RM3');
  assert.ok(calls[0].args.cid && typeof calls[0].args.cid === 'string');
  assert.deepEqual(Object.keys(calls[0].args).sort(), ['cid', 'id']);
  assert.ok(buttons(L.card(msg(), ctx)).every((b) => b.off), 'busy: the buttons wait');
  release({ ok: true });
  await tick();
  assert.ok(buttons(L.card(msg(), ctx)).every((b) => b.off), 'sent: still busy until the state says sent');
  assert.match(L.card(msg({ status: 'sent', decidedAt: at(18, 6), deliveredAs: 'C51' }), ctx), /Sent to Beta · 18:06 · C51/);
});

test('a lost answer: the retry sends the same cid', async () => {
  const L = load();
  const calls = [];
  let n = 0;
  const { ctx } = ctxOf({ cmd: async (name, args) => { calls.push(args.cid); n++; if (n === 1) return null; return { ok: true }; } });
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'approve');
  await tick();
  root.click('RM3', 'approve');
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
});

test('a second decision is refused with the time from at in the browser time zone', async () => {
  const L = load();
  // the engine runs in another zone: its text names 03:06, at is 18:06 here
  const { ctx } = ctxOf({ cmd: async () => { throw { error: 'RM3 is already sent (03:06).', at: at(18, 6) }; } });
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'approve');
  await tick();
  const h = L.card(msg(), ctx);
  assert.match(h, /<div class="lm-err" role="alert">RM3 is already sent \(18:06\)\.<\/div>/);
  assert.equal(L._.refusal({ error: 'RM3 is already rejected (10:00).', at: at(18, 8) }, ctx), 'RM3 is already rejected (18:08).');
  assert.equal(L._.refusal({ error: 'Only the owner approves a message to a Lead room.' }, ctx), 'Only the owner approves a message to a Lead room.');
});

test('Edit: a field with the text, Feature / Bug, Approve edited and Cancel; 0 and 4001 refused in red, 4000 sent', async () => {
  const L = load();
  const { ctx, calls } = ctxOf();
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'edit');
  let h = L.card(msg(), ctx);
  assert.match(h, /<textarea id="lm-t-RM3" class="lm-field" data-lm-in="text"[^>]*>\nThe offline cache drops the newest video first;\nit should drop the oldest.<\/textarea>/);
  assert.doesNotMatch(h, /<blockquote/);
  assert.deepEqual(buttons(h).map((b) => b.label), ['Feature', 'Bug', 'Approve edited', 'Cancel']);
  assert.match(h, /data-v="feature" aria-pressed="true"/);
  root.click('RM3', 'kind', 'bug');
  assert.match(L.card(msg(), ctx), /data-v="bug" aria-pressed="true"/);

  root.type('RM3', 'text', '   ');
  root.click('RM3', 'send-edit');
  h = L.card(msg(), ctx);
  assert.match(h, /<div class="lm-err" id="lm-fe-RM3" data-key="lm-fe" role="alert">The message is empty\.<\/div>/);
  assert.match(h, /aria-invalid="true"/);
  assert.match(CSS, /\.lm-err \{[^}]*color: var\(--bad\)/);

  root.type('RM3', 'text', 'x'.repeat(4001));
  assert.doesNotMatch(L.card(msg(), ctx), /The message is empty/, 'typing clears the old refusal');
  root.click('RM3', 'send-edit');
  assert.match(L.card(msg(), ctx), /The message is 4001 characters; at most 4000\./);
  assert.equal(calls.length, 0);

  root.type('RM3', 'text', 'y'.repeat(4000));
  root.click('RM3', 'send-edit');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'lead.approve');
  assert.equal(calls[0].args.text.length, 4000);
  assert.equal(calls[0].args.kind, 'bug');
  assert.equal(calls[0].args.id, 'RM3');
});

test('Edit then Cancel: back to the quote and the three buttons, nothing sent', () => {
  const L = load();
  const { ctx, calls } = ctxOf();
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'edit');
  root.type('RM3', 'text', 'changed');
  root.click('RM3', 'cancel');
  const h = L.card(msg(), ctx);
  assert.match(h, /<blockquote class="lm-text">The offline/);
  assert.deepEqual(buttons(h).map((b) => b.label), ['Approve', 'Edit', 'Reject']);
  assert.equal(calls.length, 0);
});

test('typing survives a redraw: the field keeps its id and the typed text is drawn the same', () => {
  const L = load();
  const { ctx } = ctxOf();
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'edit');
  root.type('RM3', 'text', 'half typed');
  const a = L.card(msg(), ctx);
  const b = L.card({ ...msg() }, ctx); // a new payload with the same message
  assert.equal(a, b);
  assert.match(b, /id="lm-t-RM3"[^>]*>\nhalf typed<\/textarea>/);
});

test('Reject: a reason field up to 500 with Reject and Cancel; 501 refused; sends lead.reject { id, reason }', async () => {
  const L = load();
  const { ctx, calls } = ctxOf();
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'reject');
  let h = L.card(msg(), ctx);
  assert.match(h, /<textarea id="lm-r-RM3" class="lm-field lm-why" data-lm-in="reason"[^>]*maxlength="500"/);
  assert.deepEqual(buttons(h).map((b) => b.label), ['Reject', 'Cancel']);
  root.type('RM3', 'reason', 'r'.repeat(501));
  root.click('RM3', 'send-reject');
  assert.match(L.card(msg(), ctx), /The reason is 501 characters; at most 500\./);
  assert.equal(calls.length, 0);
  root.type('RM3', 'reason', 'r'.repeat(500));
  root.click('RM3', 'send-reject');
  await tick();
  assert.deepEqual([calls[0].name, calls[0].args.id, calls[0].args.reason.length], ['lead.reject', 'RM3', 500]);
});

test('Reject with no reason sends lead.reject { id } only', async () => {
  const L = load();
  const { ctx, calls } = ctxOf();
  L.card(msg(), ctx);
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'reject');
  root.click('RM3', 'send-reject');
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].args).sort(), ['cid', 'id']);
});

test('card() is stable: the same input gives the same html; a decided card drops the owner\'s edit state', () => {
  const L = load();
  const { ctx } = ctxOf({ chips: (a, k) => `<span>${a.length}${k}</span>` });
  const m = msg({ files: ['a.png'] });
  assert.equal(L.card(m, ctx), L.card(structuredClone(m), ctx));
  const root = rootOf();
  L.bind(root, ctx);
  root.click('RM3', 'edit');
  const sent = msg({ status: 'sent', decidedAt: at(18, 6), deliveredAs: 'C51' });
  assert.equal(L.card(sent, ctx), L.card(sent, ctx));
  assert.doesNotMatch(L.card(msg(), ctx), /textarea/, 'after the decision the edit state is gone');
  assert.equal(L.card(null, ctx), '');
  assert.equal(L.card({}, ctx), '');
});

test('html is escaped: text, names and the reason', () => {
  const L = load();
  const { ctx } = ctxOf({ name: () => '<b>Beta</b>' });
  const h = L.card(msg({ text: '<script>x</script>' }), ctx);
  assert.doesNotMatch(h, /<script>|<b>Beta/);
  assert.match(h, /&lt;script&gt;x&lt;\/script&gt;/);
});

test('delivered(): "R&D · Alpha / Check 1.1 numbers approved by You · Feature · 18:06"', () => {
  const L = load();
  const { ctx } = ctxOf({ self: 'projB' });
  const item = { id: 'C51', from: 'rnd', kind: 'feature', text: 't', attachments: [], via: { project: 'projA', name: 'Alpha', thread: 'th1', title: 'Check 1.1 numbers', id: 'RM3', edited: false }, approvedBy: 'owner', at: at(18, 6) };
  assert.equal(plain(L.delivered(item, ctx)), 'R&D · Alpha / Check 1.1 numbers approved by You · Feature · 18:06');
  assert.equal(L.delivered(item, ctx), L.delivered(structuredClone(item), ctx));
  assert.equal(plain(L.delivered({ ...item, kind: 'bug', via: { ...item.via, edited: true } }, ctx)), 'R&D · Alpha / Check 1.1 numbers approved by You · Bug · 18:06 · edited by You');
  assert.equal(plain(L.delivered({ ...item, via: { project: 'projA' } }, ctx)), 'R&D · Alpha approved by You · Feature · 18:06');
  assert.equal(L.delivered(null, ctx), '');
});

test('no hex colour in web/leadmsg.css or web/leadmsg.js; motion only on opacity and transform, off under reduced motion', () => {
  for (const [f, s] of [['leadmsg.css', CSS], ['leadmsg.js', SRC]]) assert.doesNotMatch(s, /#[0-9a-fA-F]{3,8}\b(?![-\w])/, f);
  for (const m of CSS.matchAll(/transition:([^;]+);/g)) for (const part of m[1].split(',')) assert.match(part.trim(), /^(opacity|transform|none|background-color|border-color|color|outline-color)\b/, part); // 1.2.1 C7: colours may fade
  assert.match(CSS, /@keyframes lm-fade \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/);
  assert.match(CSS, /animation: lm-fade 150ms/);
  const reduce = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduce, /\.lm-chip \{ animation: none; \}/);
  assert.match(reduce, /\.lm-btn \{ transition: none; \}/);
  const phone = CSS.slice(CSS.indexOf('@media (max-width: 819.98px)'));
  assert.match(phone, /\.lm-btn \{ min-height: 44px; min-width: 44px;/);
  assert.match(CSS, /\.lm-btn:focus-visible[^{]*\{\s*outline: 2px solid var\(--accent\)/);
});

test('no file: a page without window.orchLeadMsg draws nothing and does not throw (W2)', () => {
  const window = {};
  const card = (m) => window.orchLeadMsg?.card(m, {}) ?? '';
  assert.equal(card(msg()), '');
});

// 1.2.1 E1 (F58): the card names the target by the name stored with the message from the first frame (the home list
// is read 1.5 s later, and never offline with nothing saved); the page's list wins once read; the id only with neither.
test('1.2.1 E1: "RM3 to Beta\'s Lead room" from the first frame, from toName, before the home list is read', () => {
  const L = load();
  const lookup = { list: null };
  const name = (id, stored) => lookup.list?.[id] || stored || id; // what web/app.js projName does
  const { ctx } = ctxOf({ name });
  assert.match(plain(L.card(msg({ to: 'beta', toName: 'Beta' }), ctx)), /^RM3 to Beta's Lead room/);
  assert.match(plain(L.card(msg({ to: 'beta' }), ctx)), /^RM3 to beta's Lead room/, 'neither: the id');
  lookup.list = { beta: 'Beta Two' };
  assert.match(plain(L.card(msg({ to: 'beta', toName: 'Beta' }), ctx)), /^RM3 to Beta Two's Lead room/);
  // an older page's ctx.name that knows nothing of toName still gets the stored name
  const { ctx: old } = ctxOf({ name: (id) => id });
  assert.match(plain(L.card(msg({ to: 'beta', toName: 'Beta' }), old)), /^RM3 to beta's Lead room|^RM3 to Beta's Lead room/);
  const { ctx: none } = ctxOf({ name: () => '' });
  assert.match(plain(L.card(msg({ to: 'beta', toName: 'Beta' }), none)), /^RM3 to Beta's Lead room/);
});

// ── 1.3.0 G1g (knowledge/releases/1.3.0/security-and-data.html, I8): while the engine runs too nice to mark its
// agents (payload markOff), a refused Approve or Reject also says, in a toast, what the owner can do. ──
test('G1g: a refused Approve or Reject while markOff is set toasts "Restart orch at normal priority to decide R&D messages."', async () => {
  const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  const one = (name) => APP.match(new RegExp(`^const ${name} = .*;$`, 'm'))[0];
  const fn = APP.slice(APP.indexOf('async function cmdStrict('), APP.indexOf('\n}\n', APP.indexOf('async function cmdStrict(')) + 2);
  const run = async (name, d) => {
    const toasts = [];
    const g = vm.createContext({ DEMO: false, BASE: '/p/proja', NEEDS: 'x', ui: { offline: false }, data: d, toast: (t) => toasts.push(t), refusalText: (b) => b.error,
      fetch: async () => ({ ok: false, json: async () => ({ error: 'Only the owner can decide an R&D message, on the page.' }) }) });
    vm.runInContext(`${one('MARK_OFF')}\n${one('markOffRefusal')}\n${fn}\nthis.cmdStrict = cmdStrict;`, g);
    let err = null;
    try { await g.cmdStrict(name, { id: 'RM3', cid: 'c1' }); } catch (e) { err = e; }
    assert.equal(err?.error, 'Only the owner can decide an R&D message, on the page.', 'the card still gets the refusal');
    return toasts;
  };
  for (const name of ['lead.approve', 'lead.reject']) {
    assert.deepEqual(await run(name, { markOff: true, state: {} }), ['Restart orch at normal priority to decide R&D messages.'], name);
    assert.deepEqual(await run(name, { state: {} }), [], `${name}: no markOff (an older engine, or the mark is on): no toast`);
  }
  assert.deepEqual(await run('rnd.send', { markOff: true, state: {} }), [], 'only the R&D decisions');
});
