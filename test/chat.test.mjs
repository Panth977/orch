// R&D threads (bookmark, order), attachments named by the owner, voice notes written out on this Mac.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createServer } from '../lib/server.mjs';
import { newState, openStore } from '../lib/store.mjs';
import { sttReady, transcribe } from '../lib/stt.mjs';

const OWNER = { kind: 'owner' };
// fetch with a new connection each time (as test/owner-files.test.mjs). execFileSync('say') blocks this process for
// seconds on a loaded machine, so the server closed fetch's kept-alive socket meanwhile and the next request got
// ECONNRESET ("fetch failed", 1.3.1 C3, M517).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});

test('R&D threads: bookmarked ones keep the order the owner drags them into; unbookmarked ones leave it', () => {
  const s = newState({ major: 5 });
  for (const t of ['a', 'b', 'c']) apply(s, 'rnd.new', { title: t }, OWNER);
  const [a, b, c] = s.rnd.sessions;
  apply(s, 'rnd.pin', { session: a.id }, OWNER);
  apply(s, 'rnd.pin', { session: c.id }, OWNER);
  assert.deepEqual([a.pinned, b.pinned ?? null, c.pinned], [1, null, 2]);
  apply(s, 'rnd.order', { ids: [c.id, a.id] }, OWNER);
  assert.deepEqual([c.pinned, a.pinned], [1, 2]);
  assert.throws(() => apply(s, 'rnd.order', { ids: [c.id] }, OWNER), /every bookmarked thread/);
  apply(s, 'rnd.pin', { session: c.id, pinned: false }, OWNER);
  assert.equal(c.pinned, null);
  assert.throws(() => apply(s, 'rnd.pin', { session: a.id }, { kind: 'agent', id: 'A1', role: 'developer' }), /only the owner/);
});

test('an attachment renamed before it is sent keeps its kind; a voice note comes back with its words', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-chat-'));
  const cfg = loadConfig({ stateDir: dir });
  const server = createServer({ cfg, store: openStore(dir) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const up = await (await fetch(`${base}/api/upload?name=pasted-101010.png`, { method: 'POST', body: 'png' })).json();
    const ren = (name, p = up.path) => fetch(`${base}/api/upload/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: p, name }) });
    let r = await ren('login screen');
    assert.equal(r.status, 200);
    const to = (await r.json()).path;
    assert.match(path.basename(to), /^\d{13}-login_screen\.png$/); // the extension stays
    assert.ok(fs.existsSync(to) && !fs.existsSync(up.path));
    r = await ren('x.png', '/etc/hosts');
    assert.equal(r.status, 404); // only uploads
    if (!sttReady(cfg) || process.platform !== 'darwin') return t.skip('no whisper.cpp on this machine');
    const m4a = path.join(dir, 'note.m4a');
    execFileSync('say', ['-o', m4a, '--data-format=aac', 'The login button is too small.']);
    const v = await (await fetch(`${base}/api/upload?name=voice-1.m4a`, { method: 'POST', body: fs.readFileSync(m4a) })).json();
    assert.match(v.transcript, /login button is too small/i);
    assert.ok(fs.existsSync(`${v.path}.txt`));
    const f = await fetch(`${base}/file/${path.basename(v.path)}`);
    assert.equal(f.status, 200); // the recording plays in the chat
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('https: orch makes its own certificate for every address and keeps it while they stay', async () => {
  const { ensureCert } = await import('../lib/tls.mjs');
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-tls-'));
  try {
    const a = ensureCert(dir, { names: ['DNS:localhost', 'IP:127.0.0.1', 'IP:100.64.0.7'] });
    assert.match(a.cert.toString(), /BEGIN CERTIFICATE/);
    const { X509Certificate } = await import('node:crypto');
    assert.match(new X509Certificate(a.cert).subjectAltName, /IP Address:100\.64\.0\.7/);
    const b = ensureCert(dir, { names: ['DNS:localhost', 'IP:127.0.0.1'] }); // an address gone: same certificate
    assert.equal(b.cert.toString(), a.cert.toString());
    const c = ensureCert(dir, { names: ['DNS:localhost', 'IP:10.0.0.9'] }); // a new address: a new one that keeps the old ones
    assert.notEqual(c.cert.toString(), a.cert.toString());
    assert.match(new X509Certificate(c.cert).subjectAltName, /100\.64\.0\.7.*|10\.0\.0\.9/);
    assert.ok(c.names.includes('IP:100.64.0.7') && c.names.includes('IP:10.0.0.9'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
