// Loaded before every test file (package.json scripts.test: node --import ./test/test-env.mjs --test ...).
// An agent runs npm test from its own shell, where JO_STATE_DIR, JO_MEMORY_DIR, JO_URL, JO_TOKEN and ORCH_HOME point
// at its live project: a test that started an engine or a jo command without its own folders wrote uploads into the
// live inbox (1.0.1 F27) and room.test failed. So every JO_ variable goes, and ORCH_HOME is a fresh temp folder that
// is removed when the run ends. A test that needs a variable sets it on the process it starts (test/e2e.test.mjs).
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
