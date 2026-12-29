// Loaded before every test file (package.json scripts.test: node --import ./test/test-env.mjs --test ...).
// An agent runs npm test from its own shell, where JO_STATE_DIR, JO_MEMORY_DIR, JO_URL, JO_TOKEN and ORCH_HOME point
// at its live project: a test that started an engine or a jo command without its own folders wrote uploads into the
// live inbox (1.0.1 F27) and room.test failed. So every JO_ variable goes, and ORCH_HOME is a fresh temp folder that
// is removed when the run ends. JO_CLEANUP_ROOT is set again, to a fresh folder of its own (1.9.0). A test that needs a variable sets it on the process it starts (test/e2e.test.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// node --test runs each file in a child process with this file loaded again: the first process makes the folder,
// the children (which inherit the environment) keep it.
const MARK = 'ORCH_TEST_HOME';
for (const k of Object.keys(process.env)) if (k.startsWith('JO_')) delete process.env[k];
if (!process.env[MARK] || process.env.ORCH_HOME !== process.env[MARK]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-home-'));
  process.env.ORCH_HOME = process.env[MARK] = dir;
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
}
// The safety net's temp root (1.9.0 N11): a fresh scratch folder for every test file, inside the run's ORCH_HOME, so an
// engine a test starts sweeps only there (its cache at <root>/cache), never the real temp folders or ~/.cache.
process.env.JO_CLEANUP_ROOT = fs.mkdtempSync(path.join(process.env.ORCH_HOME, 'cleanup-root-'));
