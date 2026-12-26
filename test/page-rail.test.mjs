// 1.2.1 A1 to A4: the rail of an agent (its drawer open) and of a task, and "Files N" only where a rail is drawn.
// railData and its helpers are read out of web/app.js and run in a vm over a scratch state (no browser in npm test).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const APP = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'app.js'), 'utf8');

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

// 1.2.4 K4: filesOf counts each message's video, so it needs msgFiles and the helpers that turn m.video into a file.
const NAMES = ['esc', 'href', 'P', 'OLD_OWNER', 'actorOf', 'pname', 'ONE', 'short', 'TDMARK', 'todoList', 'attName', 'fileUrl', 'withMsg', 'attsOf', 'isSound',
  'mediaUrl', 'VIDEO_MIN', 'vidKind', 'vidOf', 'msgFiles', 'filesOf',
  'AG_STATE', 'pausedWait', 'agState', 'AG_DOT', 'railAgent', 'railSteps', 'taskState', 'agentFiles', 'agentRailData', 'todoProgress', 'railData', 'agentRail', 'plainRail', 'XMARK', 'tlay', 'railCount', 'running', 'agent', 'rel', 'S', 'leadMsgs', 'projName'];

const at = (m) => `2026-12-01T10:${String(m).padStart(2, '0')}:00.000Z`;
function state() {
  return {
    chat: [
      { id: 'C1', at: at(1), from: 'agent', agent: 'A3', role: 'developer', kind: 'say', text: 'look', attachments: ['/s/inbox/1700000000000-shot.png'], files: [{ name: 'shot.png', url: '/file/1700000000000-shot.png', bytes: 10, kind: 'image' }] },
      { id: 'C2', at: at(2), from: 'owner', text: 'ok', attachments: ['/s/inbox/1700000000001-mine.png'] },
    ],
    releases: [{
      id: '1.0.0', kind: 'major', stage: 'build', title: 'First', qaqc: [], qaqcPlan: [], ops: [],
      tasks: [
        { id: 'T2', title: 'Build the rail', status: 'doing', agent: 'A3', deps: [], paths: ['web/app.js'] },
        { id: 'T4', title: 'Docs', status: 'todo', agent: 'A4', deps: [], paths: ['docs/'] },
        { id: 'T5', title: 'Later', status: 'todo', agent: null, deps: ['T2'], paths: ['x'] },
        { id: 'T6', title: 'Free', status: 'todo', agent: null, deps: [], paths: ['y'] },
      ],
      thread: [
        { id: 'M1', at: at(3), by: 'developer', agent: 'A3', kind: 'note', text: 'notes', task: 'T2', attachments: ['/s/inbox/1700000000002-notes.md'] },
        { id: 'M2', at: at(4), by: 'lead', agent: null, kind: 'lead', text: 'hi' },
      ],
    }],
    agents: [
      { id: 'A3', role: 'developer', status: 'running', release: '1.0.0', task: 'T2', todo: [{ text: 'Read', status: 'done' }, { text: 'Build', status: 'doing' }, { text: 'Test', status: 'todo' }] },
      { id: 'A4', role: 'developer', status: 'done', release: '1.0.0', task: 'T4', todo: [] },
      { id: 'A9', role: 'qaqc', status: 'failed', todo: [{ text: 'Shoot', status: 'done' }] },
    ],
    talks: [],
    rnd: { sessions: [] },
  };
}

function page(route, { drawer = null } = {}) {
  const ctx = {
    HOME: false, PROJ: 'alpha', data: { project: { name: 'Alpha' } }, BASE: '',
    ui: { route, drawer: drawer ? { id: drawer } : null, home: null, hasRail: false },
    current: () => null, releaseBars: () => '<div class="pbars">bars</div>', rndCur: () => null, AGV: () => 'rnd', SETUP: () => false,
    stageChip: (s) => s,
  };
  vm.createContext(ctx);
  vm.runInContext(`${NAMES.map(pick).join('\n')}\nthis.__ = { railData, agentRail, plainRail, tlay, railCount, running };`, ctx);
  ctx.data.state = state();
  return ctx;
}
const nm = (f) => f.name.replace(/^\d{13}-/, ''); // as web/files.js shows it
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** What web/files.js draws for a rail: its head, the Files section, People and Progress (the shape web/app.js cuts). */
const filesRail = ({ files }) => `<div class="ofr" data-key="ofr">
  <div class="ofr-head"><h2 class="ofr-title">Details</h2></div>
  <section class="ofr-sec" data-key="ofr-files"><h3>Files <span class="ofr-c">${files.length}</span></h3>${files.map(nm).join(' ') || 'No files yet'}</section>
  <section class="ofr-sec" data-key="ofr-people"><h3>People</h3></section>
  <section class="ofr-sec" data-key="ofr-progress"><h3>Progress</h3></section>
</div>`;

test('A1: with A3\'s drawer open the rail is A3: its files newest first, persona, id, state, "Task list 1 / 3" and 3 steps', () => {
  const p = page(['r', '1.0.0', 'thread'], { drawer: 'A3' });
  const rd = p.__.railData();
  assert.equal(rd.key, 'agent:A3');
  assert.deepEqual(JSON.parse(JSON.stringify(rd.files.map(nm))), ['notes.md', 'shot.png']); // M1 at :03 before C1 at :01; never the owner's file
  assert.equal(rd.progressTitle, 'Task list 1 / 3');
  assert.match(text(rd.agent), /^Developer team A3 running$/);
  assert.equal(text(rd.progress), 'Read done Build doing Test todo');
  const html = p.__.agentRail(filesRail(rd), rd);
  assert.match(text(html), /Files 2 notes\.md shot\.png Agent Developer team A3 running Task list 1 \/ 3 Read done Build doing Test todo$/);
  assert.ok(!html.includes('People'), 'no People section in an agent rail');
  assert.equal(p.__.railCount(), 2, 'A3: "Files N" counts what the rail lists');
  // closing the drawer gives the thread's rail back
  p.ui.drawer = null;
  assert.equal(p.__.railData().key, 'thread:1.0.0');
});

test('A1: an agent that left keeps its last task list; an agent with none says "No task list yet"', () => {
  const left = page(['chat'], { drawer: 'A9' }).__.railData();
  assert.equal(text(left.agent), 'QAQC team A9 left');
  assert.equal(left.progressTitle, 'Task list 1 / 1');
  const none = page(['chat'], { drawer: 'A4' }).__.railData();
  assert.equal(text(none.agent), 'Developer team A4 done');
  assert.equal(text(none.progress), 'No task list yet');
  assert.equal(none.files.length, 0);
});

test('A2: a task view has the rail of the agent building it; no agent: "No agent yet" and the task\'s state', () => {
  const t2 = page(['r', '1.0.0', 't', 'T2']).__.railData();
  assert.equal(t2.key, 'task:1.0.0:T2');
  assert.deepEqual(JSON.parse(JSON.stringify(t2.files.map(nm))), ['notes.md']); // the task's notes
  assert.equal(t2.progressTitle, 'Task list 1 / 3');
  const t5 = page(['r', '1.0.0', 't', 'T5']).__.railData();
  assert.equal(text(t5.agent), 'No agent yet');
  assert.equal(text(t5.progress), 'Task blocked'); // waits for T2
  assert.equal(text(page(['r', '1.0.0', 't', 'T6']).__.railData().progress), 'Task todo');
  assert.equal(page(['r', '1.0.0', 't', 'T9']).__.railData(), null, 'no such task: no rail, no button');
  const plain = page(['r', '1.0.0', 't', 'T5']).__.plainRail(t5);
  assert.match(text(plain), /No files yet Agent No agent yet Progress Task blocked$/);
});

test('A2: taskView draws its page inside the thread layout, so the rail exists at every width', () => {
  const src = pick('taskView');
  assert.match(src, /return tlay\(`<div class="page tpage">/);
  const p = page(['r', '1.0.0', 't', 'T2']);
  const html = p.__.tlay('<div class="page tpage">x</div>', ' tlpage');
  assert.ok(html.includes('id="rail"') && p.ui.hasRail);
});

test('A4: "Files N" only where a rail is drawn; railData is null on DEV, QAQC, DEPLOY, Settings, Activity', () => {
  for (const r of [['r', '1.0.0', 'tasks'], ['r', '1.0.0', 'qaqc'], ['r', '1.0.0', 'deploy'], ['settings'], ['activity'], ['r', '1.0.0']]) assert.equal(page(r).__.railData(), null, r.join('/'));
  const render = pick('render');
  assert.match(render, /ui\.hasRail = false;/);
  assert.match(render, /if \(ui\.hasRail && railData\(\)\) ui\.actions = /);
  assert.match(pick('syncRail'), /el && ui\.hasRail \? railData\(\) : null/);
  // an agent's drawer over a page with no rail never gives that page a Files button
  const p = page(['r', '1.0.0', 'tasks'], { drawer: 'A3' });
  assert.ok(p.__.railData(), 'the agent has rail data');
  assert.equal(p.ui.hasRail, false, 'but the DEV page draws no rail, so render() shows no button');
});

test('E3: running counts an agent standing by in the room for the owner', () => {
  const p = page(['chat']);
  p.data.state.agents.push({ id: 'A7', role: 'product-owner', status: 'waiting', inRoom: true, talk: 'K1' }, { id: 'A8', role: 'developer', status: 'running' }, { id: 'A6', role: 'developer', status: 'waiting' });
  assert.deepEqual(JSON.parse(JSON.stringify(p.__.running().map((a) => a.id))), ['A3', 'A7', 'A8']);
  assert.match(pick('take'), /Object\.assign\(a, \{ status: 'waiting', talk: t\.id, inRoom: true \}\)/);
  assert.match(pick('engineSection'), /const live = running\(\);/);
});
