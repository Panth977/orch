#!/usr/bin/env node
// A scripted brain standing in for claude in the end-to-end test: it reads its
// job from the state and does it through `jo`, like a real agent would.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Its prompt: the first stdin line (stream-json input, every session since 1.3.0), else the -p argument. The line is
// read with fs.read in a thread of the pool, so the parent watch below keeps running: its stdin is its own read-write
// end of a FIFO, and a readSync there never ended when the engine stopped before writing the line (1.3.3 R1: 5 of 5
// alive with ppid 1). Once the parent is gone it ends by SIGKILL, since process.exit does not end a process while such
// a read waits (1.3.2 F158).
const parent = process.ppid;
const gone = () => process.ppid !== parent || process.ppid === 1;
const quit = () => process.kill(process.pid, 'SIGKILL');
function firstInput(args) {
  if (args[args.indexOf('--input-format') + 1] !== 'stream-json') return args[args.indexOf('-p') + 1];
  if (gone()) quit();
  return new Promise((resolve) => {
    const watch = setInterval(() => { if (gone()) quit(); }, 500);
    const buf = Buffer.alloc(65_536);
    let got = Buffer.alloc(0);
    const end = () => {
      clearInterval(watch);
      try { resolve(JSON.parse(got.subarray(0, got.indexOf(10)).toString('utf8')).message.content.map((c) => c.text).join('')); } catch { resolve(''); }
    };
    const next = () => {
      if (got.indexOf(10) >= 0) return end();
      fs.read(0, buf, 0, buf.length, null, (e, n) => {
        if (e?.code === 'EAGAIN') return setTimeout(next, 50);
        if (e || !n) return end();
        got = Buffer.concat([got, buf.subarray(0, n)]);
        next();
      });
    };
    next();
  });
}
const JO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/jo.mjs');
const args = process.argv.slice(2);
const prompt = await firstInput(args);
const sysFile = args[args.indexOf('--append-system-prompt-file') + 1];
const jo = (...a) => execFileSync(process.execPath, [JO, ...a], { encoding: 'utf8' });
const tmp = (obj) => { const f = path.join(os.tmpdir(), `brain-${process.pid}-${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify(obj)); return f; };
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const finish = (status, summary, extra = {}) => { out({ type: 'result', is_error: false, total_cost_usd: 0.1, structured_output: { status, summary, ...extra } }); process.exit(0); };

const state = JSON.parse(execFileSync('curl', ['-s', `${process.env.JO_URL}/api/state`], { encoding: 'utf8' })).state;
const me = state.agents.find((a) => a.id === process.env.JO_AGENT);
const r = state.releases.find((x) => x.id === me.release);
if (!fs.readFileSync(sysFile, 'utf8').includes('E2E release engine')) finish('failed', 'no system prompt');
const resolveMine = () => { for (const m of r.thread.filter((x) => x.status === 'open' && x.to === me.role)) jo('remark', 'resolve', m.id, '--text', 'settled'); };

switch (`${me.role}:${me.job}`) {
  case 'product-owner:intake': {
    const chat = state.chat.find((m) => m.id === me.chat);
    if (!chat.attachments.length || !fs.existsSync(chat.attachments[0])) finish('failed', 'the zip did not arrive');
    if (/The owner answered your question/.test(prompt)) { jo('roadmap', 'set', '--n', '1'); jo('release', 'start', '--title', 'Core', '--goal', 'It boots'); finish('done', 'roadmap of 1'); }
    const video = path.join(os.tmpdir(), `brain-${process.pid}-q.html`);
    fs.writeFileSync(video, '<!doctype html><title>Video: two decisions</title><p>tsvg player</p>');
    const q = JSON.parse(jo('ask', '--video', video, '--form', tmp({ title: 'Two decisions before the roadmap', questions: [
      { id: 'platforms', q: 'Which platforms first?', options: ['Android and macOS', 'All'], recommended: 0 },
      { id: 'android', q: 'Which Android build first?', options: ['Direct APK', 'Google Play'], recommended: 0, why: 'Play may refuse the App runtime' },
    ] })));
    finish('waiting', 'asked', { question_id: q.id });
  }
  case 'product-owner:plan': jo('release', 'update', '--doc', `knowledge/releases/${r.id}/index.html`); finish('done', 'planned');
  case 'product-owner:remarks': resolveMine(); finish('done', 'answered');
  case 'task-manager:tasking':
    if (!r.thread.some((m) => m.by === 'task-manager' && m.kind === 'remark')) { jo('remark', '--to', 'product-owner', 'Which shells?'); finish('waiting', 'asked the PO'); }
    jo('task', 'add', '--title', 'Core', '--paths', 'core/');
    jo('task', 'add', '--title', 'Shell', '--paths', 'shell/');
    jo('task', 'add', '--title', 'Hello', '--deps', 'T1,T2', '--paths', 'apps/');
    // The aspects of the release's QAQC mode (1.7.0 M9): Normal plans behaviour only, Full both.
    jo('qaqc', 'plan', '--file', tmp([{ id: 'behaviour', title: 'Behaviour', why: 'every row, start time' }, ...(r.qaqcMode?.mode === 'normal' ? [] : [{ id: 'security', title: 'Security', why: 'who may run what' }])]));
    if (r.carried_ops?.length && !/never ran/.test(prompt)) finish('failed', 'the parent\'s operations were not handed over');
    jo('ops', 'plan', '--file', tmp([{ title: 'Update the cloud', what: `deploy-cloud ${r.id}`, verify: 'GET /health shows the version' }, { title: 'Rebuild the APK', what: 'build + upload to the bucket' }]));
    finish('done', '3 tasks');
  case 'task-manager:remarks': resolveMine(); finish('done', 'accepted');
  case 'developer:build': {
    const t = r.tasks.find((x) => x.id === me.task);
    jo('todo', 'set', `Read ${t.id} and the document | Build it in ${t.paths.join(',')} | Test and review`);
    jo('todo', 'done', '1');
    for (const p of t.paths) { fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, `${r.id}-${t.id}.txt`), 'built\n'); } // cwd = the repository
    jo('task', 'remark', `built ${me.task}`);
    if (me.task === 'T1' && me.runs === 1 && r.kind === 'major') process.exit(9); // one crash: the engine must resume it
    if (me.task === 'T2' && r.kind === 'major') jo('thread', 'post', '--kind', 'decision', 'CBOR on the bridge');
    if (me.task === 'T2' && r.kind === 'major') { // The owner is there: the talk happens inside one run
      jo('room', 'join', '--topic', 'Try the shell', 'Does the window open?', '--options', 'Yes|No');
      const said = jo('room', 'wait', '--min', '0.6');
      if (!/> it opens/.test(said)) finish('failed', `no answer in the room: ${said}`);
      jo('room', 'leave', '--text', 'The window opens on their Mac');
    }
    if (me.task === 'T3' && r.kind === 'major') { // The owner is away: the run ends and their message brings the session back
      if (!/> keep it blue/.test(prompt)) { jo('room', 'join', '--topic', 'The colour', 'Blue or green?'); finish('waiting', 'in the main room'); }
      jo('room', 'leave', '--text', 'Hello stays blue', '--product');
    }
    jo('todo', 'done', '2'); jo('todo', 'done', '3');
    finish('done', `built ${me.task}`);
  }
  case 'qaqc:qaqc': {
    const fail = me.aspect === 'behaviour' && r.kind === 'major';
    jo('qaqc', 'verdict', '--verdict', fail ? 'fail' : 'pass', '--summary', fail ? 'slow' : 'fine', '--doc', `knowledge/releases/${r.id}/qaqc/${me.aspect}.html`, '--failures-file', tmp(fail ? [{ kind: 'broken', sev: 'major', title: 'Cold start 2 s', where: 'core/src/registry.rs:57', proof: 'am start -W: 2010 ms p50, budget 1000 ms' }] : []));
    finish('done', 'checked');
  }
  case 'developer:lessons': {
    const shown = jo('show'); // the failures with where + proof
    if (!/QAQC failures to learn from/.test(shown) || !/proof: /.test(shown)) finish('failed', 'no failures shown');
    finish('done', '1 lesson');
  }
  case 'qaqc:bug': jo('bug', 'confirm', '--failures-file', tmp([{ kind: 'broken', sev: 'major', title: 'Dock flickers', where: 'Home > Dock', proof: 'screen recording frames 12-14' }])); finish('done', 'reproduced');
  case 'developer:deploy': {
    if (r.stage !== 'deploy' || r.qaqc.some((q) => q.verdict !== 'pass')) finish('failed', 'deploy before QAQC passed');
    for (const o of r.ops) jo('ops', 'done', o.id, '--text', `ran ${o.what}`);
    finish('done', 'deployed');
  }
  case 'product-owner:knowledge': finish('done', `${r.id} works.`);
  case 'product-owner:next': jo('engine', 'done', '--why', 'the roadmap is complete'); finish('done', 'done');
  case 'task-manager:story': {
    const f = JSON.parse(jo('story', 'facts'));
    if (!(f.cost_usd.total > 0) || !f.stages.planning || f.tasks.planned == null) finish('failed', `facts are missing: ${JSON.stringify(f).slice(0, 200)}`);
    const v = path.join(os.tmpdir(), `brain-story-${process.pid}.html`);
    fs.writeFileSync(v, `<html><body>story of ${r.id}: ${f.tasks.total} tasks, ${f.questions_to_owner.length} questions, USD ${f.cost_usd.total}</body></html>`);
    const page = path.join(path.dirname(r.doc), 'what-happened.html'); // cwd = the repository
    fs.mkdirSync(path.dirname(page), { recursive: true });
    fs.mkdirSync(path.join(path.dirname(page), 'assets'), { recursive: true });
    fs.copyFileSync(v, path.join(path.dirname(page), 'assets/what-happened.html'));
    fs.writeFileSync(page, `<html><body><iframe class="video" title="Video: what happened" src="assets/what-happened.html"></iframe>What happened in ${r.id}: ${f.operations.planned.map((o) => `${o.id} ${o.status}`).join(', ')}</body></html>`);
    jo('release', 'story', '--video', v, '--text', `${r.id}: ${f.tasks.total} tasks, ${f.qaqc.length} QAQC aspects, next: ${f.release.next}`);
    finish('done', 'story told');
  }
  default: finish('failed', `no script for ${me.role}:${me.job}`);
}
