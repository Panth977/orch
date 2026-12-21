// MGR-57 round 16: what made 5.0.0 slow inside an agent: sleep loops, cold builds.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { cacheEnv } from '../lib/runner.mjs';

const JO = path.resolve(import.meta.dirname, '../bin/jo.mjs');
const run = promisify(execFile);

test('jo wait returns as soon as the marker line is in the log, and exits 2 while still running', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jo-wait-'));
  const log = path.join(dir, 'x.log');
  fs.writeFileSync(log, 'building\n');
  setTimeout(() => fs.appendFileSync(log, 'exit 0\n'), 1500);
  const t0 = Date.now();
  const { stdout } = await run('node', [JO, 'wait', '--log', log, '--until', '^exit']);
  assert.ok(Date.now() - t0 < 9000, 'returned within one check after the marker');
  assert.match(stdout, /exit 0\n-- done after \d+ s/);
  await assert.rejects(run('node', [JO, 'wait', '--log', log, '--until', '^never', '--max', '0.02']), (e) => e.code === 2 && /still running/.test(e.stdout));
  const p = spawn('sleep', ['1']);
  const r = await run('node', [JO, 'wait', '--pid', String(p.pid), '--max', '0.5']);
  assert.match(r.stdout, /pid \d+ ended/);
  fs.rmSync(dir, { recursive: true });
});

test('agents share one sccache and the gradle build cache; off when buildCache is false', () => {
  const env = cacheEnv({ buildCache: true }, (n) => (n === 'sccache' ? '/opt/homebrew/bin/sccache' : null));
  assert.equal(env.RUSTC_WRAPPER, '/opt/homebrew/bin/sccache');
  assert.equal(env.CARGO_INCREMENTAL, '0');
  assert.match(env.SCCACHE_DIR, /orch-sccache$/);
  assert.match(env.GRADLE_OPTS, /org\.gradle\.caching=true/);
  assert.equal(cacheEnv({ buildCache: true }, () => null).RUSTC_WRAPPER, undefined);
  assert.deepEqual(cacheEnv({ buildCache: false }), {});
});
