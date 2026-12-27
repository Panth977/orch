// One FAKE_PLAN shared by many claude stand-ins at once (1.6.2 G3, F178): each step is taken by exactly one stand-in,
// none ever reads a half-written plan, a plan that cannot be read fails with one line naming it, and a missing plan
// still fails at once as before (owner-test tests point FAKE_PLAN at no-plan.json). No engine: the stand-ins are
// started straight from the test with -p (no stdin read) and a plain "done" step, so each takes one step and exits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'fake-claude.mjs');
const base = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JO_') && k !== 'FAKE_PLAN'));

// One stand-in run: its exit code and what it wrote.
const run = (plan, agent, extra = {}) => new Promise((ok) => {
  const c = spawn(process.execPath, [FAKE, '-p', `prompt of ${agent}`], { env: { ...base(), FAKE_PLAN: plan, JO_PROJECT: 'projA', JO_AGENT: agent, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => ok({ code, out, err }));
});

// 16 stand-ins at once, each taking 4 steps one after another: 64 steps from one plan. The plan carries 16 KB of
// padding, larger than the 11 KB plan torn in F178, so a torn write would show as a parse error.
test('G3: 16 stand-ins take 64 steps from one plan at once, each step once, 10 of 10', { timeout: 600_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    for (let it = 1; it <= 10; it++) {
      const plan = path.join(dir, `plan-${it}.json`);
      const steps = Array.from({ length: 64 }, (_, n) => ({ do: 'done', id: `S${n + 1}` }));
      fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps, pad: 'x'.repeat(16_384) }));
      const t0 = Date.now();
      const results = await Promise.all(Array.from({ length: 16 }, async (_, w) => {
        const got = [];
        for (let k = 0; k < 4; k++) got.push(await run(plan, `A${w * 4 + k + 1}`));
        return got;
      }));
      const all = results.flat();
      for (const r of all) {
        assert.equal(r.code, 0, `a stand-in failed: ${r.err}`);
        assert.doesNotMatch(r.err, /SyntaxError|cannot read the plan/);
      }
      const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
      const ids = st.calls.map((c) => c.id);
      assert.equal(st.calls.length, 64, 'one call per stand-in');
      assert.equal(st.i, 64, 'every step taken');
      assert.equal(new Set(ids).size, 64, `each step taken once: ${ids.join(' ')}`);
      assert.deepEqual([...ids].sort(), steps.map((s) => s.id).sort());
      assert.deepEqual(new Set(st.calls.map((c) => c.agent)).size, 64);
      assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.(lock|tmp)$/.test(f)), [], 'no lock or temp file left');
      console.log(`iteration ${it}: 64 steps by 16 stand-ins in ${Date.now() - t0} ms, load ${os.loadavg()[0].toFixed(0)}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('G3: a plan that does not parse fails within the limit with one line naming the plan', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    const plan = path.join(dir, 'plan.json');
    fs.writeFileSync(plan, '{"i": 0, "calls": [], "steps": ["do');
    const t0 = Date.now();
    const r = await run(plan, 'A1', { FAKE_PLAN_WAIT_MS: '500' });
    const ms = Date.now() - t0;
    assert.equal(r.code, 2);
    const lines = r.err.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, r.err);
    assert.ok(lines[0].startsWith(`fake-claude: cannot read the plan ${plan}: `), lines[0]);
    assert.equal(r.out, '', 'no result: the engine reads it as a failed run');
    assert.equal(fs.existsSync(`${plan}.lock`), false, 'the lock is let go');
    console.log(`corrupt plan: failed after ${ms} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('G3: a plan that does not exist fails at once as before, with no lock left', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    const plan = path.join(dir, 'no-plan.json');
    const r = await run(plan, 'A1');
    assert.equal(r.code, 1);
    assert.match(r.err, /ENOENT/);
    assert.deepEqual(fs.readdirSync(dir), [], 'nothing written for a missing plan (no -p input record, no lock)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('G3: a lock left by a stand-in that is gone is taken over', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    const plan = path.join(dir, 'plan.json');
    fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: ['done'] }));
    const dead = await new Promise((ok) => { const c = spawn(process.execPath, ['-e', '0']); c.on('close', () => ok(c.pid)); });
    fs.writeFileSync(`${plan}.lock`, String(dead));
    const r = await run(plan, 'A1', { FAKE_PLAN_WAIT_MS: '20000' });
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).calls.length, 1);
    assert.equal(fs.existsSync(`${plan}.lock`), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
