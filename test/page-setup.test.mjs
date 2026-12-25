// 1.2.7 the page's one setup-open helper (web/app.js fresh()): it follows setupOpen from the payload (written by the
// engine from state.setup.done alone), keeps the 1.2.6 guess on an older lib/ that sends none (W1), and every place that
// chose between the Setup Agent and the Lead room goes through it (S1, S5). An outbox chat.send the engine refused while
// setup is open shows its refusal word for word with Discard, in the Lead room and in the Setup Agent's place (G4).
// The functions are read out of web/app.js and run in a vm, as test/page-design.test.mjs does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
const OUTBOX = fs.readFileSync(path.join(ROOT, 'web', 'outbox.js'), 'utf8');
const R1 = "Setup isn't done yet. Finish it in the Setup thread, then send this again.";

/** The source of one top-level function or const of web/app.js (one line, or up to its first line ending in ;). */
function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  const m = APP.match(new RegExp(`^const ${name} = `, 'm'));
  if (m) return APP.slice(m.index, APP.indexOf(';\n', m.index) + 1);
  throw new Error(`no ${name} in web/app.js`);
}
function lift(names, ctx = {}) {
  const g = vm.createContext({ Date, Number, String, Set, Map, JSON, Math, Array, Object, parseInt, encodeURIComponent, ...ctx });
  vm.runInContext(`${names.map(pick).join('\n')}\n${names.map((n) => `this.${n} = ${n};`).join('\n')}`, g);
  return g;
}
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** fresh() over one payload: { setupOpen?, state } in a project page (HOME and DEMO false unless given). */
function openOf(payload, { HOME = false, DEMO = false } = {}) {
  const g = lift(['S', 'fresh'], { data: payload, HOME, DEMO });
  return g.fresh();
}
const empty = () => ({ releases: [], roadmap: null, setup: null });

test('S5: the helper returns setupOpen when the payload has it, whatever releases or roadmap say', () => {
  assert.equal(openOf({ setupOpen: true, state: { releases: [{ id: '1.0.0' }], roadmap: { n: 3, set_at: 'x' }, setup: { done: true } } }), true);
  assert.equal(openOf({ setupOpen: true, state: empty() }), true);
  assert.equal(openOf({ setupOpen: false, state: empty() }), false, 'set up, no release, no roadmap: the Lead room');
  assert.equal(openOf({ setupOpen: false, state: { releases: [], roadmap: null, setup: { done: false } } }), false);
});

test('S1: the 4 F151 states follow setupOpen alone (open, open, open, closed)', () => {
  const states = [
    { setupOpen: true, state: { releases: [], roadmap: { n: 1, set_at: '2026-12-25T10:00:00Z' }, setup: { done: false } } },
    { setupOpen: true, state: { releases: [{ id: '0.1.0' }], roadmap: null, setup: { done: false } } },
    { setupOpen: true, state: { releases: [{ id: '1.0.0' }, { id: '1.1.0' }], roadmap: { n: 2 }, setup: { done: false, reopened_at: 'x' } } },
    { setupOpen: false, state: { releases: [], roadmap: null, setup: { done: true, major: 1 } } },
  ];
  assert.deepEqual(states.map((p) => openOf(p)), [true, true, true, false]);
});

test('W1: with no setupOpen (an older lib/) the page keeps the 1.2.6 guess', () => {
  assert.equal(openOf({ state: empty() }), true, 'no release, no roadmap, no setup record: the Setup Agent');
  assert.equal(openOf({ state: { ...empty(), releases: [{ id: '1.0.0' }] } }), false, 'a release');
  assert.equal(openOf({ state: { ...empty(), roadmap: { n: 2 } } }), false, 'roadmap.n');
  assert.equal(openOf({ state: { ...empty(), roadmap: { set_at: '2026-12-25T10:00:00Z' } } }), false, 'roadmap.set_at');
  assert.equal(openOf({ state: { ...empty(), setup: { done: true } } }), false, 'setup.done');
  assert.equal(openOf({ state: { ...empty(), setup: { done: false } } }), true);
  for (const odd of [null, 'true', 1, 0]) assert.equal(openOf({ setupOpen: odd, state: { ...empty(), releases: [{ id: '1.0.0' }] } }), false, `setupOpen ${JSON.stringify(odd)} is not a boolean: the guess`);
});

test('S5: home and the demo never show the Setup Agent', () => {
  assert.equal(openOf({ setupOpen: true, state: empty() }, { HOME: true }), false);
  assert.equal(openOf({ setupOpen: true, state: empty() }, { DEMO: true }), false);
  assert.equal(openOf({ state: empty() }, { HOME: true }), false);
  assert.equal(openOf({ state: empty() }, { DEMO: true }), false);
});

test('S5: one helper: the old guess appears only inside fresh(), and every former caller goes through it', () => {
  const guess = /releases\?\.length && !S\(\)\.roadmap\?\.n/g;
  assert.equal((APP.match(guess) ?? []).length, 1, 'the 1.2.6 guess is written once');
  assert.match(pick('fresh'), guess);
  assert.match(pick('fresh'), /typeof data\.setupOpen === 'boolean' \? data\.setupOpen :/, 'setupOpen first, the guess only without it');
  assert.equal((APP.replace(/^\/\/.*$/gm, '').match(/setupOpen/g) ?? []).length, 2, 'setupOpen is read only by fresh() (comments aside)');
  assert.match(pick('readHash'), /ui\.route\[0\] === 'chat' && !ui\.route\[1\] && fresh\(\)\) \{ ui\.route = \['setup'\]/, '#/chat opens #/setup');
  assert.match(pick('ownCounts'), /setup: fresh\(\)/, 'the badge');
  assert.match(pick('projectTree'), /if \(fresh\(\)\) out \+= node\(\{ to: '#\/setup'/, 'the sidebar row');
  assert.equal((APP.match(/\bfresh\(\)/g) ?? []).length, 3, 'three callers, no fourth guess');
});

// The sidebar itself, with the real fresh() (test/page-design.test.mjs stubs it).
function tree(payload) {
  const store = new Map();
  const state = { chat: [], leadMessages: [], engine: {}, agents: [], rnd: { folders: [] }, ...payload.state };
  const releases = state.releases;
  const g = lift(['esc', 'warn', 'href', 'cap99', 'isOpen', 'CHEV', 'group', 'node', 'sel', 'ic', 'OP_CHIP', 'opState', 'deployGroup', 'leadMsgs', 'leadWaiting', 'SEEN_KEY', 'roomMsgs', 'unreadCount', 'newestAt', 'leadUnread', 'RELKEY', 'keyStage', 'relForget', 'relOpen', 'minorsOf', 'minorNodes', 'S', 'fresh', 'projectTree'], {
    PROJ: 'alpha', DEMO: false, HOME: false, OLD_OWNER: 'x-old', data: { ...payload, state },
    ui: { open: new Set(), shut: new Set(), route: ['activity'], memHas: false, relStage: {} }, saveGroups: () => {},
    IN_FLIGHT: ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'], stageChip: (st) => `<span class="chip st">${st}</span>`,
    setupSession: () => null, openTalks: () => [],
    majors: () => releases, patchesOf: () => [], planned: () => [], ver: (v) => v.split('.').map(Number),
    releaseNodes: (r) => `<div class="rel" data-r="${r.id}"></div>`, threadTree: () => '<div class="threads"></div>',
    isMe: (w) => w === 'owner', ICON: new Proxy({}, { get: () => '<svg></svg>' }), WAND: '<svg></svg>', FOLDER: '<svg></svg>',
    chev: () => '', PERSONAS: ['lead'], avatar: () => '', pname: (p) => p,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });
  const rows = [...g.projectTree().matchAll(/<span class="lbl">([^<]+)<\/span>/g)].map((m) => m[1]);
  return rows.includes('Setup Agent') ? (rows.includes('Lead room') ? 'both' : 'Setup Agent') : rows.includes('Lead room') ? 'Lead room' : 'neither';
}

test('S1, W1: the sidebar shows the Setup Agent or the Lead room as the one helper says', () => {
  const rel = [{ id: '1.0.0', kind: 'major', stage: 'achieved' }];
  assert.equal(tree({ setupOpen: true, state: { releases: rel, roadmap: { n: 1 }, setup: { done: false } } }), 'Setup Agent', 'reopened with releases');
  assert.equal(tree({ setupOpen: false, state: { releases: [], roadmap: null, setup: { done: true } } }), 'Lead room', 'set up, nothing yet');
  assert.equal(tree({ state: { releases: rel, roadmap: null, setup: null } }), 'Lead room', 'old lib/, releases, no setup record: as 1.2.6');
  assert.equal(tree({ state: { releases: [], roadmap: null, setup: null } }), 'Setup Agent', 'old lib/, fresh: as 1.2.6');
});

// ── G4: the outbox refused row ──
function rowsVm({ entries, route }) {
  return lift(['esc', 'hhmm', 'clock', 'refusalText', 'obId', 'obKind', 'obReason', 'obBad', 'obState', 'pendingBubble', 'SETUP', 'setupRefused'], {
    ui: { route }, waiting: (pred) => entries.filter(pred),
  });
}
const refused = { cid: 'c-1', base: '/p/proja', kind: 'chat.send', name: 'chat.send', args: { text: 'Build me the product', to: 'lead' }, at: '2026-12-26T17:40:00Z', tries: 1, status: 'not-delivered', reason: R1, error: R1, reason_at: null, files: [] };

test('G4: an outbox chat.send refused with R1 shows R1 word for word and Discard', () => {
  const g = rowsVm({ entries: [refused], route: ['chat'] });
  const html = g.pendingBubble(refused);
  assert.ok(text(html).includes(`Build me the product`));
  assert.ok(text(html).includes(`Not delivered: ${R1}`), text(html));
  assert.match(html, /<button class="idl obdrop" data-obdrop="c-1">Discard<\/button>/);
  assert.match(html, /class="bub me pend bad"/);
});

test('G4: in the Setup Agent place (#/chat opened #/setup) the refused Lead room message shows too; waiting ones and R&D ones do not', () => {
  const waitingOne = { ...refused, cid: 'c-2', status: 'waiting', reason: null, error: null };
  const rnd = { ...refused, cid: 'c-3', kind: 'rnd.send', name: 'rnd.send' };
  const g = rowsVm({ entries: [refused, waitingOne, rnd], route: ['setup'] });
  const rows = g.setupRefused();
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((r) => r[0]))), ['obh:c-1', 'ob:c-1']);
  assert.ok(text(rows[1][1]).includes(R1));
  assert.match(rows[1][1], /data-obdrop="c-1">Discard</);
  assert.equal(rowsVm({ entries: [refused], route: ['rnd'] }).setupRefused().length, 0, 'an R&D thread shows no Lead room message');
  assert.match(pick('rndItems'), /\.\.\.setupRefused\(\)\]/, 'the Setup Agent view draws them');
});

test('G4: web/outbox.js keeps the engine refusal word for word, sends it nowhere again, and Discard removes it', async () => {
  const g = { console, Date, Math, JSON, Promise, Map, Set, Error, URL, setTimeout, clearTimeout, setInterval: () => 0, encodeURIComponent };
  vm.createContext(g);
  vm.runInContext(OUTBOX, g);
  let up = false;
  const calls = [];
  const fetch = async (url, opts) => {
    if (!up) throw new TypeError('Failed to fetch');
    calls.push(JSON.parse(opts.body).name);
    return new Response(JSON.stringify({ error: R1 }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const box = g.OrchOutbox.create({ store: g.OrchOutbox.memoryStore(), fetch });
  const put = JSON.parse(JSON.stringify(await box.put({ base: '/p/proja', kind: 'chat.send', name: 'chat.send', args: { text: 'Build me the product', to: 'lead' } })));
  await box.flush(); // offline: kept
  assert.equal(JSON.parse(JSON.stringify(await box.list()))[0].status, 'waiting');
  up = true; // orch is back
  await box.flush();
  const [x] = JSON.parse(JSON.stringify(await box.list()));
  assert.equal(x.status, 'not-delivered');
  assert.equal(x.reason, R1);
  for (let i = 0; i < 3; i++) await box.flush();
  assert.deepEqual(calls, ['chat.send'], 'tried once, never sent again by itself');
  await box.discard(put.id ?? put.cid ?? x.id);
  assert.deepEqual(JSON.parse(JSON.stringify(await box.list())), []);
});
