// Tests never touch live data (1.1.0 S1). An agent's shell has JO_STATE_DIR, JO_MEMORY_DIR, ORCH_HOME, JO_URL and
// JO_TOKEN set to its live project. What a caller passes to loadConfig wins over them, and test/test-env.mjs (loaded
// before every test file by npm test) removes every JO_ variable and points ORCH_HOME at a temp folder of its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VARS = ['JO_STATE_DIR', 'JO_MEMORY_DIR', 'ORCH_HOME', 'JO_REPO', 'JO_COMMIT'];

/** Runs fn with these variables set, then puts the environment back as it was. */
function withEnv(vars, fn) {
  const old = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
}

test('S1c: what a caller passes to loadConfig wins over JO_STATE_DIR, JO_MEMORY_DIR and ORCH_HOME', () => {
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-live-'));
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-mine-'));
  // The "live" home has a config.json: with home passed, it is never read.
  fs.mkdirSync(path.join(live, 'home'));
  fs.writeFileSync(path.join(live, 'home', 'config.json'), JSON.stringify({ model: 'live-model' }));
  const env = { JO_STATE_DIR: path.join(live, 'state'), JO_MEMORY_DIR: path.join(live, 'memory'), ORCH_HOME: path.join(live, 'home'), JO_REPO: path.join(live, 'repo'), JO_COMMIT: '0' };
  withEnv(env, () => {
    // Nothing passed: the environment still points a lone engine at its folders (as before).
    const plain = loadConfig();
    assert.equal(plain.stateDir, env.JO_STATE_DIR);
    assert.equal(plain.memoryDir, env.JO_MEMORY_DIR);
    assert.equal(plain.home, env.ORCH_HOME);
    assert.equal(plain.model, 'live-model');
    assert.equal(plain.repo, env.JO_REPO);
    // Each passed alone wins.
    const stateDir = path.join(mine, 'state');
    const memoryDir = path.join(mine, 'memory');
    const home = path.join(mine, 'home');
    assert.equal(loadConfig({ stateDir }).stateDir, stateDir);
    assert.equal(loadConfig({ memoryDir }).memoryDir, memoryDir);
    assert.equal(loadConfig({ home }).home, home);
    assert.notEqual(loadConfig({ home }).model, 'live-model', 'the live config.json is not read');
    // A test's own stateDir keeps its memory beside it, never the live JO_MEMORY_DIR.
    assert.equal(loadConfig({ stateDir }).memoryDir, path.join(stateDir, 'memory'));
    // All three together, and the repository and commit too.
    const all = loadConfig({ stateDir, memoryDir, home, repo: path.join(mine, 'repo'), commit: true });
    assert.deepEqual([all.stateDir, all.memoryDir, all.home, all.repo, all.commit], [stateDir, memoryDir, home, path.join(mine, 'repo'), true]);
    for (const v of [all.stateDir, all.memoryDir, all.home, all.repo]) assert.ok(!v.startsWith(live), v);
  });
  fs.rmSync(live, { recursive: true, force: true });
  fs.rmSync(mine, { recursive: true, force: true });
});

test('S1: test/test-env.mjs removes every JO_ variable and gives ORCH_HOME a temp folder of its own', () => {
  const sentinel = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sentinel-'));
  const env = { ...process.env, JO_STATE_DIR: path.join(sentinel, 'state'), JO_MEMORY_DIR: path.join(sentinel, 'memory'), ORCH_HOME: path.join(sentinel, 'home'), JO_URL: 'http://127.0.0.1:9', JO_TOKEN: 'x', JO_PROJECT: 'proja', JO_AGENT: 'A1' };
  delete env.ORCH_TEST_HOME;
  const out = JSON.parse(execFileSync(process.execPath, ['--import', path.join(HERE, 'test-env.mjs'), '-e', 'console.log(JSON.stringify({ jo: Object.keys(process.env).filter((k) => k.startsWith("JO_")), home: process.env.ORCH_HOME, exists: require("node:fs").existsSync(process.env.ORCH_HOME), root: process.env.JO_CLEANUP_ROOT, rootExists: require("node:fs").existsSync(process.env.JO_CLEANUP_ROOT) }))'], { env, encoding: 'utf8' }));
  // Every JO_ variable goes; the one set again is the safety net's root, a fresh folder inside the run's home (1.9.0 N11).
  assert.deepEqual(out.jo, ['JO_CLEANUP_ROOT']);
  assert.ok(out.root.startsWith(out.home + path.sep), out.root);
  assert.equal(out.rootExists, true);
  assert.ok(!out.home.startsWith(sentinel), out.home);
  assert.ok(out.home.startsWith(fs.realpathSync(os.tmpdir())) || out.home.startsWith(os.tmpdir()), out.home);
  assert.equal(out.exists, true, 'the folder exists while the run lasts');
  assert.equal(fs.existsSync(out.home), false, 'and is removed when it ends');
  assert.deepEqual(fs.readdirSync(sentinel), [], 'nothing written under the sentinel');
  fs.rmSync(sentinel, { recursive: true, force: true });
  // This run itself (npm test loads it): no JO_ variable, and ORCH_HOME is not the owner's ~/.orch.
  if (process.env.ORCH_TEST_HOME) {
    assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith('JO_')), ['JO_CLEANUP_ROOT']);
    assert.ok(process.env.JO_CLEANUP_ROOT.startsWith(process.env.ORCH_HOME + path.sep));
    assert.notEqual(path.resolve(process.env.ORCH_HOME), path.join(os.homedir(), '.orch'));
  }
});
