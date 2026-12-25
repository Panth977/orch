// 1.3.0 M1 (interface I6): a talk stores when the owner last wrote in it as owner_at. A store from before 1.3.0 holds
// that under the field named after the old actor kind: at its first load each scope keeps a copy state.pre-1.3.0.json
// (only when a talk has the old field), renames it on every talk, open and closed, keeping the value (a talk with both
// keeps owner_at), and the engine logs "talk field owner_at: N talks migrated". The next load finds 0: no copy, no log.
// A store not yet on the 1.1.0 actor kind runs that migration first, each with its own copy. The bell reads the new
// field (no ring within 5 minutes of the owner's last message). The old key is built from the one exported constant:
// no test holds its literal.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { due } from '../lib/bell.mjs';
import { createProject } from '../lib/projects.mjs';
import { OLD_TALK_FIELD, migrateTalkField, newState, openStore, ownerAt } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// A port from the system (listen on 0), above 49999 where no test file picks a random one (1.3.0 F132).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
const OLD_KIND = OLD_TALK_FIELD.replace(/_at$/, ''); // the actor kind before 1.1.0, from the same constant

/** A 1.2.3-shaped store: 3 talks, the old field on 2, both fields on 1 (written by hand, say). */
function oldTalks(at) {
  const s = newState();
  s.talks.push(
    { id: 'K1', agent: 'A1', role: 'developer', status: 'open', asks_at: null, [OLD_TALK_FIELD]: at[0], rung_at: null },
    { id: 'K2', agent: 'A2', role: 'qaqc', status: 'closed', closed_by: 'agent', asks_at: null, [OLD_TALK_FIELD]: null, rung_at: null },
    { id: 'K3', agent: 'A3', role: 'product-owner', status: 'open', asks_at: null, owner_at: at[2], [OLD_TALK_FIELD]: '2026-01-01T00:00:00.000Z', rung_at: null },
  );
  return s;
}
const AT = ['2026-12-25T10:00:00.000Z', null, '2026-12-25T11:00:00.000Z'];

test('the constant is the one place of the old name; the reader falls back to it', () => {
  assert.equal(OLD_TALK_FIELD, `${OLD_KIND}_at`);
  assert.equal(ownerAt({ owner_at: 'a', [OLD_TALK_FIELD]: 'b' }), 'a');
  assert.equal(ownerAt({ [OLD_TALK_FIELD]: 'b' }), 'b', 'a store the migration never reached still reads');
  assert.equal(ownerAt({}), null);
  const s = oldTalks(AT);
  assert.equal(migrateTalkField(s), 3);
  assert.deepEqual(s.talks.map((t) => [t.owner_at, Object.hasOwn(t, OLD_TALK_FIELD)]), [[AT[0], false], [null, false], [AT[2], false]], 'values kept; both fields: owner_at stays');
  assert.equal(migrateTalkField(s), 0);
});

test('openStore: copy once, rename, save; the second load does nothing; 1.1.0 runs first with its own copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-talkfield-'));
  const file = path.join(dir, 'state.json');
  const s = oldTalks(AT);
  s.chat.push({ id: 'C1', at: AT[0], from: OLD_KIND, kind: 'talk', to: ['A1'], text: 'hi', read: [] }); // not yet on 1.1.0
  const raw = JSON.stringify(s, null, 2);
  fs.writeFileSync(file, raw);
  const st = openStore(dir);
  assert.equal(st.migrated, 1, 'the 1.1.0 actor kind first');
  assert.equal(st.talksMigrated, 3);
  assert.equal(fs.readFileSync(path.join(dir, 'state.pre-1.1.0.json'), 'utf8'), raw, 'its copy: the store as it was');
  assert.equal(fs.readFileSync(path.join(dir, 'state.pre-1.3.0.json'), 'utf8'), raw, 'and the one of 1.3.0');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.talks.map((t) => t.owner_at), [AT[0], null, AT[2]]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(OLD_TALK_FIELD), 'saved without the old field');
  assert.equal(saved.chat[0].from, 'owner');
  // Second load: nothing to do, no new copy.
  fs.rmSync(path.join(dir, 'state.pre-1.3.0.json'));
  const again = openStore(dir);
  assert.equal(again.talksMigrated, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'state.pre-1.3.0.json')), 'no copy when no talk has the old field');
  // A fresh store and one with talks already on owner_at: no copy either.
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-talkfield-new-'));
  openStore(d2);
  assert.ok(!fs.existsSync(path.join(d2, 'state.pre-1.3.0.json')));
});

test('the engine logs it once per scope; a restart logs nothing and copies nothing', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-talkfield-engine-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'state.json'), JSON.stringify(oldTalks(AT), null, 2));
  const logFile = path.join(home, 'engine.log');
  // One start of the engine, with the claude stand-in (nothing starts: the project is paused; 1.3.0 F131). It counts
  // only when the state it serves names its pid: another run may take the port in between, then it starts again.
  const run = async () => {
    for (let i = 0; i < 6; i++) {
      const port = await freePort();
      const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' });
      const exit = new Promise((r) => eng.on('exit', r));
      let gone = false;
      exit.then(() => { gone = true; });
      let ours = false;
      const end = Date.now() + 30_000;
      while (!gone && !ours && Date.now() < end) {
        try { ours = (await (await fetch(`http://127.0.0.1:${port}/p/proja/api/state`)).json()).state.engine.pid === eng.pid; } catch {}
        if (!ours) await sleep(150);
      }
      eng.kill('SIGTERM');
      await exit;
      if (ours) return;
    }
    throw new Error('the scratch engine did not start');
  };
  await run();
  const lines = () => fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes('talk field owner_at'));
  assert.equal(lines().length, 1);
  assert.match(lines()[0], /talk field owner_at: 3 talks migrated \(project proja\)$/);
  assert.ok(fs.existsSync(path.join(sdir, 'state.pre-1.3.0.json')));
  const copyAt = fs.statSync(path.join(sdir, 'state.pre-1.3.0.json')).mtimeMs;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8')).talks.map((t) => t.owner_at), [AT[0], null, AT[2]]);
  await run();
  assert.equal(lines().length, 1, 'nothing logged at the second start');
  assert.equal(fs.statSync(path.join(sdir, 'state.pre-1.3.0.json')).mtimeMs, copyAt, 'the copy is never made again');
});

test('the bell stays quiet for a talk whose owner wrote 2 minutes ago, after the migration', () => {
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  const two = new Date(now - 2 * 60_000).toISOString();
  const s = oldTalks([two, null, null]);
  s.talks.splice(1);
  s.talks[0].asks_at = new Date(now - 60_000).toISOString(); // it stands by for the owner
  migrateTalkField(s);
  assert.deepEqual(due(s, { bellEveryMin: 60 }, now), [], 'the owner wrote 2 minutes ago: no ring');
  s.talks[0].owner_at = new Date(now - 6 * 60_000).toISOString();
  assert.equal(due(s, { bellEveryMin: 60 }, now).length, 1, 'six minutes ago: it rings');
});
