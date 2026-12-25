// A bad percent-encoding in a path (%, %zz, %E0%A4) answers 400 "bad path" on every route, at the root and under
// /p/<id>/, and the engine stays up (1.2.0 X1, from 1.1.0/L1: decodeURIComponent threw in lib/engine.mjs /p/<id> and
// /logo/ and in lib/server.mjs /doc/, and the uncaught error took the engine down). Good paths answer as before.
// A scratch engine: its own ORCH_HOME and ports, project proja "Alpha"; its stderr and engine.log are read after.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// The path is sent as written (no client normalises it).
const get = (port, p) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(b).toString() })); });
  req.on('error', reject);
  req.end();
});

test('bad percent-encoding: 400 bad path everywhere, the engine stays up, good paths as before', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-bad-path-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(path.join(repo, 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'knowledge', 'index.html'), '<!doctype html><title>Knowledge</title>');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const port = 47950 + Math.floor(Math.random() * 40);
  let stderr = '';
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: ['ignore', 'ignore', 'pipe'] });
  eng.stderr.on('data', (c) => { stderr += c; });
  let exited = false;
  eng.on('exit', () => { exited = true; });
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  try {
    await until('engine', async () => (await get(port, '/p/proja/api/state')).status === 200);
    // X1a: every listed route and form, at the root and under /p/proja/.
    const routes = (b) => [`/p/${b}`, `/p/${b}/`, `/p/${b}/api/state`, `/p/proja/${b}`, `/p/proja/api/${b}`, `/doc/${b}`, `/p/proja/doc/knowledge/${b}`, `/logo/${b}`,
      `/file/${b}`, `/p/proja/file/${b}`, `/media/${b}`, `/p/proja/media/${b}`, `/docs/${b}`, `/p/proja/docs/${b}`, `/${b}`, `/x${b}y`, `/demo/${b}`];
    let n = 0;
    for (const bad of ['%', '%zz', '%E0%A4']) {
      for (const p of routes(bad)) {
        const r = await get(port, p);
        assert.deepEqual([r.status, r.body], [400, 'bad path'], p);
        n++;
      }
    }
    assert.ok(n >= 45);
    // X1b: still up, nothing logged as an uncaught error.
    assert.equal(exited, false, 'the engine stays up');
    assert.equal((await get(port, '/api/state')).status, 200);
    assert.equal((await get(port, '/p/proja/api/state')).status, 200);
    assert.equal(stderr, '', 'nothing on stderr');
    const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
    assert.ok(!/URIError|uncaught|tick failed/i.test(log), log);
    // X1c: good paths as before.
    assert.equal((await get(port, '/p/proja/doc/knowledge/index.html')).status, 200);
    assert.equal((await get(port, '/p/proja/doc/knowledge/a%20b.html')).status, 404);
    assert.equal((await get(port, '/docs/')).status, 200);
    assert.equal((await get(port, '/docs/nope.html')).status, 404);
    assert.equal((await get(port, '/p/proja/file/nope.png')).status, 404);
    assert.equal((await get(port, '/p/proja/media/q-nope.html')).status, 404);
    assert.equal((await get(port, '/logo/proja')).status, 404); // no logo set
    assert.equal((await get(port, '/p/proja')).status, 301);
    assert.equal((await get(port, '/p/nope/')).status, 302); // an unknown project goes to the list
    assert.equal((await get(port, '/p/proja/api/nope')).status, 404);
    assert.equal((await get(port, '/')).status, 200);
    assert.equal(exited, false);
  } finally {
    eng.kill('SIGTERM');
  }
});
