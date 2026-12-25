// The page's API: who may write, what is hidden, the demo stays read-only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../lib/config.mjs';
import { createServer } from '../lib/server.mjs';
import { openStore } from '../lib/store.mjs';
import { demoState } from '../demo/make.mjs';

const DOCS = new URL('../demo/docs/', import.meta.url).pathname;

test('api: tokens, sanitizing, demo read-only, files, upload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-srv-'));
  const cfg = loadConfig({ stateDir: dir });
  const store = openStore(dir);
  store.state.setup = { done: true }; // set up: the owner's feature is taken (1.2.7 G1)
  store.state.agents.push({ id: 'A1', role: 'product-owner', release: null, token: 'secret-token', status: 'running' });
  const demo = { state: demoState(), save() {}, onChange() {} };
  const server = createServer({ cfg, store, demo });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const st = await (await fetch(`${base}/api/state`)).json();
    assert.equal(st.mode, 'live');
    assert.ok(!JSON.stringify(st).includes('secret-token'));
    let r = await post('/api/cmd', { name: 'roadmap.set', args: { n: 2 } }, { authorization: 'Bearer wrong' });
    assert.equal(r.status, 401);
    r = await post('/api/cmd', { name: 'roadmap.set', args: { n: 2 } }, { authorization: 'Bearer secret-token' });
    assert.equal(r.status, 200);
    assert.equal(store.state.roadmap.n, 2);
    r = await post('/api/cmd', { name: 'chat.send', args: { text: 'hi' } }, { authorization: 'Bearer secret-token' });
    assert.equal(r.status, 400); // an agent cannot write in the owner's chat
    r = await post('/api/cmd', { name: 'chat.send', args: { text: 'Build it', kind: 'feature' } }); // The owner, from this Mac
    assert.equal(r.status, 200);
    assert.equal(store.state.chat.at(-1).from, 'owner'); // the lead takes it with a thumbs-up, no message (1.3.0 L1, L2)
    assert.deepEqual(store.state.chat.at(-1).reactions.map((x) => x.kind), ['thumbsup']);
    const up = await (await fetch(`${base}/api/upload?name=repo.zip`, { method: 'POST', body: 'PK' })).json();
    assert.ok(fs.existsSync(up.path));

    r = await post('/demo/api/cmd', { name: 'engine.pause', args: {} });
    assert.equal(r.status, 403);
    const d = await (await fetch(`${base}/demo/api/state`)).json();
    assert.equal(d.mode, 'demo');
    assert.equal(d.state.memory, undefined);
    assert.ok((await (await fetch(`${base}/demo/api/log/A41`)).json()).lines.length);
    // Documents are served as files: pages, their CSS and videos; sandboxed; only under the knowledge folder.
    const doc = await fetch(`${base}/demo/doc/knowledge/releases/5.1.0/index.html`);
    assert.equal(doc.status, 200);
    assert.match(doc.headers.get('content-security-policy'), /sandbox allow-scripts/);
    assert.doesNotMatch(doc.headers.get('content-security-policy'), /allow-same-origin/);
    const css = await fetch(`${base}/demo/doc/knowledge/releases/5.1.0/assets/doc.css`);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const pages = (await (await fetch(`${base}/demo/api/docs?dir=knowledge/releases/5.1.0`)).json()).pages;
    assert.equal(pages[0], 'knowledge/releases/5.1.0/index.html');
    assert.equal(pages.length, 4);
    const kp = (await (await fetch(`${base}/demo/api/docs`)).json()).pages;
    assert.equal(kp[0], 'knowledge/index.html');
    assert.ok(kp.every((x) => !x.includes('/releases/')));
    assert.equal((await fetch(`${base}/doc/CLAUDE.md`)).status, 403);
    assert.equal((await fetch(`${base}/doc/knowledge/..%2Forch%2Fstate%2Fstate.json`)).status, 403);
    assert.equal((await fetch(`${base}/api/docs?dir=..%2F..`)).status, 403);
    // a persona's starter context: memory, role brief, starter skills (the demo adds lessons to the real starter)
    const pc = await (await fetch(`${base}/demo/api/persona?persona=developer`)).json();
    assert.match(pc.memory, /## Lessons from QAQC\n[\s\S]*- Open SQLite stores lazily/);
    assert.match(pc.role, /You are a developer/);
    assert.match(pc.skills, /Recipe: lessons/);
    const live = await (await fetch(`${base}/api/persona?persona=..%2F..%2Fetc`)).json();
    assert.equal(live.memory, '');
  } finally { server.close(); }
});

test('demo data is internally consistent', () => {
  const s = demoState();
  const ids = new Set(s.agents.map((a) => a.id));
  for (const r of s.releases) {
    for (const t of r.tasks) { for (const d of t.deps) assert.ok(r.tasks.some((x) => x.id === d), `${r.id} ${t.id} dep ${d}`); if (t.agent) assert.ok(ids.has(t.agent), t.agent); }
    if (r.parent) assert.ok(s.releases.some((x) => x.id === r.parent));
    for (const q of r.qaqc) assert.ok(r.qaqcPlan.some((p) => p.id === q.aspect), `${r.id} ${q.aspect}`);
    if (r.doc) assert.ok(fs.existsSync(path.join(DOCS, r.doc)), r.doc);
    for (const q of r.qaqc) if (q.doc) assert.ok(fs.existsSync(path.join(DOCS, q.doc)), q.doc);
  }
  for (const a of s.agents.filter((x) => x.question)) assert.ok(s.questions.some((q) => q.id === a.question));
  for (const m of s.chat.filter((x) => x.question)) assert.ok(s.questions.some((q) => q.id === m.question));
});

// 1.2.0 X5: a command that carries a video and is refused leaves no q-*.html behind (home: "unknown command ask
// here"; a project: a room message from an agent that is not in the room, an ask without its title). X7 (I6): a
// refusal whose text names a time answers { error, at }.
test('a refused command with a video leaves no file; a refusal with a time carries at', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-srv-x5-'));
  const hdir = path.join(dir, 'home');
  const pdir = path.join(dir, 'proj');
  const hcfg = { ...loadConfig({ stateDir: hdir }), stateDir: hdir, isHome: true };
  const pcfg = { ...loadConfig({ stateDir: pdir }), stateDir: pdir };
  const hstore = openStore(hdir);
  const pstore = openStore(pdir);
  pstore.state.agents.push({ id: 'A1', role: 'developer', release: null, token: 'tok-dev', status: 'running' });
  const { homeApply } = await import('../lib/home.mjs');
  const { createHandler } = await import('../lib/server.mjs');
  const kokoro = { status: () => null, stop() {} };
  const hh = createHandler({ cfg: hcfg, store: hstore, kokoro, scope: 'home', apply: homeApply({ cfg: { home: dir }, registry: null, orch: null }) });
  const ph = createHandler({ cfg: pcfg, store: pstore, kokoro });
  const http = await import('node:http');
  const server = http.createServer((req, res) => { const p = new URL(req.url, 'http://x').pathname; return p.startsWith('/p/x/') ? ph(req, res, p.slice(4)) : hh(req, res, p); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body, token) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const files = (d) => { try { return fs.readdirSync(path.join(d, 'media')); } catch { return []; } };
  const video_html = '<!doctype html><title>Video</title>';
  try {
    const before = files(hdir).length;
    let r = await post('/api/cmd', { name: 'ask', args: { title: 'One', form: { questions: [] }, video_html } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /^unknown command ask here/);
    assert.equal(files(hdir).length, before, 'home/media holds the same files');
    r = await post('/p/x/api/cmd', { name: 'room.say', args: { text: 'hi', video_html } }, 'tok-dev');
    assert.equal(r.status, 400);
    r = await post('/p/x/api/cmd', { name: 'ask', args: { form: { questions: [] }, video_html } }, 'tok-dev');
    assert.equal(r.status, 400);
    assert.deepEqual(files(pdir).filter((f) => /^q-/.test(f)), [], 'no q-*.html left');
    // A video that went through stays.
    r = await post('/p/x/api/cmd', { name: 'room.join', args: { topic: 'Mail', text: 'Did it arrive?', video_html } }, 'tok-dev');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(files(pdir).filter((f) => /^q-/.test(f)).length, 1);
    // X7: an outbox answer to a question settled meanwhile: the refusal names the time and carries it.
    const at = '2026-03-01T12:34:00.000Z';
    pstore.state.questions.push({ id: 'Q9', status: 'answered', answered_at: at, text: 'Which?', form: [{ id: 'a', q: 'Which?', options: ['x', 'y'] }] });
    r = await post('/p/x/api/cmd', { name: 'question.answer', cid: 'c-x7', args: { question: 'Q9', answers: { a: 'x' } } });
    assert.equal(r.status, 400);
    assert.equal(r.body.at, at);
    const d = new Date(at);
    assert.equal(r.body.error, `this question was already answered at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}.`);
    r = await post('/p/x/api/cmd', { name: 'roadmap.set', args: { n: 0 } }, 'tok-dev');
    assert.equal(r.status, 400);
    assert.equal('at' in r.body, false, 'a refusal without a time has no at');
    // G1: a page the orch page shows (a sandboxed document, video or attached HTML file: Origin null) or another site
    // never writes, even from this Mac where no token means the owner. The page itself, jo and agents (no Origin) do.
    const host = new URL(base).host;
    const raw = (headers) => fetch(`${base}/p/x/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name: 'engine.start', args: {} }) });
    pstore.state.engine.paused = true;
    for (const h of [{ origin: 'null' }, { origin: 'http://elsewhere.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null', 'content-type': 'text/plain' }]) {
      const x = await raw(h);
      assert.equal(x.status, 403, JSON.stringify(h));
      assert.equal((await x.json()).error, 'Writes come only from the orch page itself.');
    }
    assert.equal(pstore.state.engine.paused, true, 'nothing applied');
    const up = await fetch(`${base}/p/x/api/upload?name=x.html`, { method: 'POST', headers: { origin: 'null' }, body: '<p>x</p>' });
    assert.equal(up.status, 403);
    assert.equal((await raw({ origin: `http://${host}`, 'content-type': 'application/json' })).status, 200);
    assert.equal(pstore.state.engine.paused, false);
    assert.equal((await raw({ 'sec-fetch-site': 'same-origin' })).status, 200);
    assert.equal((await raw({})).status, 200);
  } finally { server.close(); }
});
