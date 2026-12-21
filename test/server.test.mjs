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
    assert.equal(store.state.chat.at(-1).from, 'lead'); // the lead acknowledges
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
