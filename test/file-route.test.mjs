// File links refuse symlinks and bad names (1.1.0 S4), on a scratch engine, on the root (home) and on /p/proja/:
// a plain picture, voice note or video answers 200 with the file; a symlink in the inbox or media folder (4-link.png
// -> state.json) answers 404 Not found and nothing of state.json; a malformed name (bad percent-encoding, a NUL, a
// .. part, a backslash, empty) answers 400 Bad file name; 200 random byte names never answer 500.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { createServer, fileKind, fileName, openPlain } from '../lib/server.mjs';
import { loadConfig } from '../lib/config.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there, so two files running at once never meet on one (1.3.1 C3). The engine counts as started only when the state
// it serves names its own pid; else it starts again on new ports (another run may have taken one in between).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
/** start(port, httpsPort) spawns the engine; answers { eng, port, httpsPort } once /api/state names eng's pid. */
async function engineOn(start) {
  for (let i = 0; i < 6; i++) {
    const [port, httpsPort] = [await freePort(), await freePort()];
    const eng = start(port, httpsPort);
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port, httpsPort }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// fetch with a new connection each time: a spawnSync (jo) blocks this process for seconds on a loaded machine, the
// engine closes a kept-alive socket meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

// The exact path goes out as written (fetch would normalise some of these).
const get = (port, p) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end();
});

test('fileName refuses malformed names; openPlain refuses links, folders and missing files', () => {
  for (const raw of ['%E0%A4%A', '..%2Fstate.json', 'a%00.png', 'a%5Cb.png', '', '.', '..', '%2E%2E', 'a/b.png', '%']) assert.equal(fileName(raw), null, raw);
  assert.equal(fileName('1-pic.png'), '1-pic.png');
  assert.equal(fileName('a%20b.png'), 'a b.png');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-plain-'));
  fs.writeFileSync(path.join(dir, 'secret.json'), '{"token":"x"}');
  fs.mkdirSync(path.join(dir, 'inbox'));
  fs.writeFileSync(path.join(dir, 'inbox', 'ok.png'), 'png');
  fs.symlinkSync(path.join(dir, 'secret.json'), path.join(dir, 'inbox', 'link.png'));
  fs.symlinkSync('../secret.json', path.join(dir, 'inbox', 'rel.png'));
  fs.mkdirSync(path.join(dir, 'inbox', 'sub.png'));
  const ok = openPlain(path.join(dir, 'inbox'), 'ok.png');
  assert.equal(ok.size, 3);
  fs.closeSync(ok.fd);
  for (const n of ['link.png', 'rel.png', 'sub.png', 'gone.png']) assert.equal(openPlain(path.join(dir, 'inbox'), n), null, n);
});

test('/file/ and /media/ on the root and /p/proja/: 200 plain, 404 links, 400 bad names, never 500', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-file-route-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' }));
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const scopes = [
    { base: '', stateDir: path.join(home, 'home') },
    { base: '/p/proja', stateDir: path.join(home, 'projects', 'proja', 'state') },
  ];
  try {
    for (const s of scopes) await until(`state.json of ${s.base || 'root'}`, () => fs.existsSync(path.join(s.stateDir, 'state.json')) && get(port, `${s.base}/api/state`).then((r) => r.status === 200));
    const PIC = crypto.randomBytes(64);
    const VOICE = crypto.randomBytes(48);
    const VIDEO = '<!doctype html><title>video</title><p>a video page</p>';
    for (const s of scopes) {
      const inbox = path.join(s.stateDir, 'inbox');
      const media = path.join(s.stateDir, 'media');
      fs.mkdirSync(inbox, { recursive: true });
      fs.mkdirSync(media, { recursive: true });
      fs.writeFileSync(path.join(inbox, '1-pic.png'), PIC);
      fs.writeFileSync(path.join(inbox, '2-note.m4a'), VOICE);
      fs.writeFileSync(path.join(media, 'q-1-abc.html'), VIDEO);
      fs.symlinkSync(path.join(s.stateDir, 'state.json'), path.join(inbox, '4-link.png'));
      fs.symlinkSync(path.join(s.stateDir, 'state.json'), path.join(media, 'q-link.html'));
      const state = fs.readFileSync(path.join(s.stateDir, 'state.json'), 'utf8');
      const where = s.base || 'root';

      // S4d: a picture, a voice note and a video still open.
      let r = await get(port, `${s.base}/file/1-pic.png`);
      assert.equal(r.status, 200, where);
      assert.equal(r.type, 'image/png');
      assert.deepEqual(r.body, PIC);
      r = await get(port, `${s.base}/file/2-note.m4a`);
      assert.equal(r.status, 200, where);
      assert.deepEqual(r.body, VOICE);
      r = await get(port, `${s.base}/media/q-1-abc.html`);
      assert.equal(r.status, 200, where);
      assert.equal(r.body.toString(), VIDEO);

      // S4a: a link answers as missing, with nothing of state.json.
      for (const p of [`${s.base}/file/4-link.png`, `${s.base}/media/q-link.html`, `${s.base}/file/9-gone.png`, `${s.base}/media/q-gone.html`]) {
        r = await get(port, p);
        assert.equal(r.status, 404, p);
        assert.equal(r.body.toString(), 'Not found', p);
        assert.ok(!r.body.toString().includes('"version"') && !r.body.toString().includes(state.slice(0, 40)), p);
      }

      // S4b: malformed names answer 400 Bad file name; a bad percent-encoding answers 400 bad path before any route
      // decodes it (1.2.0 X1).
      for (const route of ['/file/', '/media/']) {
        for (const bad of ['..%2Fstate.json', 'a%00.png', 'a%5Cb.png', '']) {
          r = await get(port, `${s.base}${route}${bad}`);
          assert.equal(r.status, 400, `${where} ${route}${bad}`);
          assert.equal(r.body.toString(), 'Bad file name');
        }
        r = await get(port, `${s.base}${route}%E0%A4%A`);
        assert.equal(r.status, 400, `${where} ${route}%E0%A4%A`);
        assert.equal(r.body.toString(), 'bad path');
      }

      // S4c: 200 random byte names, 0 answers of 500.
      let fives = 0;
      for (let i = 0; i < 200; i++) {
        const bytes = crypto.randomBytes(1 + (i % 24));
        const raw = [...bytes].map((b) => `%${b.toString(16).padStart(2, '0').toUpperCase()}`).join('');
        r = await get(port, `${s.base}${i % 2 ? '/file/' : '/media/'}${raw}`);
        if (r.status >= 500) fives++;
        assert.ok([400, 404].includes(r.status), `${raw}: ${r.status}`);
      }
      assert.equal(fives, 0, where);
    }
  } finally {
    eng.kill('SIGTERM');
  }
});

// 1.2.0 I5 (thread-files-and-forms.html C3): the payload gives every attachment as { name, url, bytes, kind } beside
// the stored path strings (which old pages still read), and /file/ and /media/ serve every kind so it never runs as
// the page: a page sandboxed, text as plain text, a zip or an unknown kind as a download.
test('attachment info in the payload, and how each kind is served', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-att-info-'));
  const cfg = { ...loadConfig({ stateDir: dir }), stateDir: dir };
  const store = openStore(dir);
  const inbox = path.join(dir, 'inbox');
  const media = path.join(dir, 'media');
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(media, { recursive: true });
  const put = (d, n, body) => { fs.writeFileSync(path.join(d, n), body); return path.join(d, n); };
  const atts = [put(inbox, '1712345678901-shot.png', 'png'), put(inbox, '1712345678902-page.html', '<p>page</p>'), put(inbox, '1712345678903-spec.pdf', '%PDF'),
    put(inbox, '1712345678904-notes.md', '# n'), put(inbox, '1712345678905-repo.zip', 'PK'), put(inbox, '1712345678906-data.xyz', 'x'), path.join(inbox, '1712345678907-gone.png'),
    put(media, 'lm-1712345678908-1-cache.png', 'png2')];
  put(media, 'q-1-abc.html', '<p>video</p>');
  const s = store.state;
  s.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', text: 'files', attachments: atts }, { id: 'C2', at: new Date().toISOString(), from: 'agent', text: 'a video', video: 'q-1-abc.html', attachments: [] });
  s.questions.push({ id: 'Q1', status: 'open', text: 'Which?', video: 'q-1-abc.html' });
  s.rnd.sessions.push({ id: 'R1', title: 'T', messages: [{ id: 'r1', from: 'owner', text: 'see', attachments: [atts[0]] }, { id: 'r2', from: 'rnd', text: 'ok', video: 'rnd-R1-1.html' }] });
  s.leadMessages = [{ id: 'RM1', files: [atts[7]], status: 'waiting' }];
  store.save();
  const server = createServer({ cfg, store });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const st = JSON.parse((await get(port, '/api/state')).body.toString()).state;
    const c1 = st.chat.find((m) => m.id === 'C1');
    assert.deepEqual(c1.attachments, atts, 'the stored strings stay for old pages (W2)');
    assert.deepEqual(c1.files, [
      { name: 'shot.png', url: '/file/1712345678901-shot.png', bytes: 3, kind: 'image' },
      { name: 'page.html', url: '/file/1712345678902-page.html', bytes: 11, kind: 'page' },
      { name: 'spec.pdf', url: '/file/1712345678903-spec.pdf', bytes: 4, kind: 'pdf' },
      { name: 'notes.md', url: '/file/1712345678904-notes.md', bytes: 3, kind: 'text' },
      { name: 'repo.zip', url: '/file/1712345678905-repo.zip', bytes: 2, kind: 'archive' },
      { name: 'data.xyz', url: '/file/1712345678906-data.xyz', bytes: 1, kind: 'file' },
      { name: 'gone.png', url: '/file/1712345678907-gone.png', bytes: null, kind: 'image' },
      { name: 'cache.png', url: '/media/lm-1712345678908-1-cache.png', bytes: 4, kind: 'image' },
    ]);
    const video = { name: 'q-1-abc.html', url: '/media/q-1-abc.html', bytes: 12, kind: 'video' };
    assert.deepEqual(st.chat.find((m) => m.id === 'C2').videoFile, video);
    assert.deepEqual(st.questions[0].videoFile, video);
    assert.deepEqual(st.rnd.sessions[0].messages[0].files, [c1.files[0]]);
    assert.deepEqual(st.rnd.sessions[0].messages[1].videoFile, { name: 'rnd-R1-1.html', url: '/media/rnd-R1-1.html', bytes: null, kind: 'video' });
    assert.deepEqual(st.leadMessages[0].files, [c1.files[7]]);
    assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes('"bytes"'), false, 'nothing of it is stored');
    for (const [n, k] of [['a.JPG', 'image'], ['a.svg', 'image'], ['a.webp', 'image'], ['q-2-x.html', 'video'], ['x.tsvg.zip', 'video'], ['a.mp4', 'video'], ['a.webm', 'video'], ['a.htm', 'page'], ['a.json', 'text'], ['a.csv', 'text'], ['a.mjs', 'text'], ['a.css', 'text'], ['a.log', 'text'], ['a.txt', 'text'], ['a', 'file']]) assert.equal(fileKind(n), k, n);
    // Served: each kind as itself, never as this page.
    const head = async (p) => { const r = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: p }, (res) => { res.resume(); res.on('end', () => resolve(res)); })); return r; };
    let r = await head('/file/1712345678902-page.html');
    assert.equal(r.statusCode, 200);
    assert.match(r.headers['content-security-policy'], /^sandbox/);
    r = await head('/file/1712345678904-notes.md');
    assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
    r = await head('/file/1712345678903-spec.pdf');
    assert.equal(r.headers['content-type'], 'application/pdf');
    r = await head('/file/1712345678905-repo.zip');
    assert.equal(r.headers['content-disposition'], 'attachment; filename="repo.zip"');
    r = await head('/file/1712345678906-data.xyz');
    assert.deepEqual([r.headers['content-type'], r.headers['content-disposition']], ['application/octet-stream', 'attachment; filename="data.xyz"']);
    r = await head('/media/lm-1712345678908-1-cache.png');
    assert.deepEqual([r.statusCode, r.headers['content-type'], r.headers['x-content-type-options']], [200, 'image/png', 'nosniff']);
    assert.equal((await head('/file/1712345678907-gone.png')).statusCode, 404);
    assert.equal((await head('/media/state.json')).statusCode, 404, 'media serves only its video pages and R&D copies');
  } finally { server.close(); }
});
