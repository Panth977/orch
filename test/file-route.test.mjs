// File links refuse symlinks and bad names (1.1.0 S4), on a scratch engine, on the root (home) and on /p/proja/:
// a plain picture, voice note or video answers 200 with the file; a symlink in the inbox or media folder (4-link.png
// -> state.json) answers 404 Not found and nothing of state.json; a malformed name (bad percent-encoding, a NUL, a
// .. part, a backslash, empty) answers 400 Bad file name; 200 random byte names never answer 500.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { fileName, openPlain } from '../lib/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const port = 49000 + Math.floor(Math.random() * 900);
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' });
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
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

      // S4b: malformed names answer 400 Bad file name.
      for (const route of ['/file/', '/media/']) {
        for (const bad of ['%E0%A4%A', '..%2Fstate.json', 'a%00.png', 'a%5Cb.png', '']) {
          r = await get(port, `${s.base}${route}${bad}`);
          assert.equal(r.status, 400, `${where} ${route}${bad}`);
          assert.equal(r.body.toString(), 'Bad file name');
        }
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
