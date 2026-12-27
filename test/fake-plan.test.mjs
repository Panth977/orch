// One FAKE_PLAN shared by many claude stand-ins at once (1.6.2 G3, F178; 1.6.3 H1, H2, F184): each step is taken by
// exactly one stand-in, none ever reads a half-written plan, a plan that cannot be read fails with one line naming it,
// and a missing plan still fails at once as before (owner-test tests point FAKE_PLAN at no-plan.json). The lock never
// has two holders: a takeover of a stale token moves only that token, never one a live stand-in made after it was
// judged (FAKE_PLAN_RACE_MS holds a stand-in in that gap), and a holder killed with the lock never blocks the rest
// (FAKE_PLAN_HOLD holds a stand-in with the lock so the test can kill it there). No engine: the stand-ins are started
// straight from the test with -p (no stdin read) and a plain "done" step, so each takes one step and exits.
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
async function sixteenBy64(label, rounds, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    for (let it = 1; it <= rounds; it++) {
      const plan = path.join(dir, `plan-${it}.json`);
      const steps = Array.from({ length: 64 }, (_, n) => ({ do: 'done', id: `S${n + 1}` }));
      fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps, pad: 'x'.repeat(16_384) }));
      const t0 = Date.now();
      const results = await Promise.all(Array.from({ length: 16 }, async (_, w) => {
        const got = [];
        for (let k = 0; k < 4; k++) got.push(await run(plan, `A${w * 4 + k + 1}`, extra));
        return got;
      }));
      const all = results.flat();
      for (const r of all) {
        assert.equal(r.code, 0, `a stand-in failed: ${r.err}`);
        assert.doesNotMatch(r.err, /SyntaxError|cannot read the plan/);
      }
      const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
      const ids = st.calls.map((c) => c.id);
      assert.equal(st.calls.length, 64, `one call per stand-in (${label}, iteration ${it})`);
      assert.equal(st.i, 64, 'every step taken');
      assert.equal(new Set(ids).size, 64, `each step taken once: ${ids.join(' ')}`);
      assert.deepEqual([...ids].sort(), steps.map((s) => s.id).sort());
      assert.deepEqual(new Set(st.calls.map((c) => c.agent)).size, 64);
      assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free'], 'the lock is free, nothing left in its folder');
      console.log(`${label} iteration ${it}: 64 steps by 16 stand-ins in ${Date.now() - t0} ms, load ${os.loadavg()[0].toFixed(0)}`);
    }
    assert.deepEqual(fs.readdirSync(dir).filter((f) => !/^plan-\d+\.json(\.locks)?$/.test(f)), [], 'no temp file or folder left');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('G3: 16 stand-ins take 64 steps from one plan at once, each step once, 10 of 10', { timeout: 600_000 }, () => sixteenBy64('plain', 10, {}));

// A stand-in that judged a token stale waits 30 ms before it takes it over: the window of F184, where the holder it
// judged finished and another stand-in took the lock meanwhile. 1.6.2 then deleted that live lock.
test('H1: the same with FAKE_PLAN_RACE_MS=30, each step once, 3 of 3', { timeout: 600_000 }, () => sixteenBy64('race 30 ms', 3, { FAKE_PLAN_RACE_MS: '30' }));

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
    assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free'], 'the lock is let go');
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


// A stand-in started and left running: its child process (to kill it) and its end.
const start = (plan, agent, extra = {}, pre = []) => {
  const c = spawn(process.execPath, [...pre, FAKE, '-p', `prompt of ${agent}`], { env: { ...base(), FAKE_PLAN: plan, JO_PROJECT: 'projA', JO_AGENT: agent, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  return { c, end: new Promise((ok) => c.on('close', (code, sig) => ok({ code, sig, out, err }))) };
};
const deadPid = () => new Promise((ok) => { const c = spawn(process.execPath, ['-e', '0']); c.on('close', () => ok(c.pid)); });
const until = async (what, fn, ms = 60_000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 10)); } };
const tokens = (plan) => { try { return fs.readdirSync(`${plan}.locks`).filter((f) => /^(free|held\.|commit\.)/.test(f)); } catch { return []; } };
const newPlan = (dir, n) => {
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array.from({ length: n }, (_, k) => ({ do: 'done', id: `S${k + 1}` })) }));
  return plan;
};
// A lock folder as a holder leaves it: its token named for the pid and time given, no free token.
const plantHeld = (plan, pid, at) => { fs.mkdirSync(`${plan}.locks`); fs.writeFileSync(path.join(`${plan}.locks`, `held.${pid}.${at}.zz1`), ''); };

test('H2: a lock held by a stand-in that is gone is taken over', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    const plan = newPlan(dir, 1);
    plantHeld(plan, await deadPid(), Date.now());
    const r = await run(plan, 'A1', { FAKE_PLAN_WAIT_MS: '20000' });
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).calls.length, 1);
    assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('H2: a lock older than 10 s is taken over though its holder lives', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  const live = spawn('/bin/sleep', ['60']);
  try {
    const plan = newPlan(dir, 1);
    plantHeld(plan, live.pid, Date.now() - 10_500);
    const r = await run(plan, 'A1', { FAKE_PLAN_WAIT_MS: '20000' });
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).calls.length, 1);
    assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free']);
  } finally { live.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
});

// F184 itself, made certain: A judges the dead holder's token stale and is held 5 s before it takes it over. Meanwhile
// B takes the same token over and holds the lock 6 s. When A wakes, B's token must stay, the only token, until B ends:
// 1.6.2 deleted the lock that was there by then (B's) and took the plan beside B.
test('H1: a lock a live stand-in made after another judged the old one stale is never removed while held', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
  try {
    const plan = newPlan(dir, 2);
    plantHeld(plan, await deadPid(), Date.now());
    const mark = path.join(dir, 'a-started');
    const pre = path.join(dir, 'mark.mjs');
    fs.writeFileSync(pre, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(mark)}, '');\n`);
    const a = start(plan, 'A1', { FAKE_PLAN_RACE_MS: '5000' }, ['--import', pre]);
    await until('A to start', () => fs.existsSync(mark));
    await new Promise((r) => setTimeout(r, 1000)); // A has read the folder and judged the dead token by now
    const b = start(plan, 'A2', { FAKE_PLAN_HOLD: 'take:6000' });
    const mine = await until('B to hold the lock', () => tokens(plan).find((t) => t.startsWith(`held.${b.c.pid}.`)), 30_000);
    const seenAt = Date.now();
    let samples = 0;
    while (Date.now() - seenAt < 5000) { // A wakes inside this span (5 s after its judgement), B holds through it
      assert.deepEqual(tokens(plan), [mine], 'B keeps the lock, nobody else holds it');
      samples++;
      await new Promise((r) => setTimeout(r, 10));
    }
    const [ra, rb] = await Promise.all([a.end, b.end]);
    assert.equal(ra.code, 0, ra.err);
    assert.equal(rb.code, 0, rb.err);
    const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
    assert.deepEqual(st.calls.map((c) => c.id).sort(), ['S1', 'S2'], 'each step once');
    assert.deepEqual(st.calls.map((c) => c.agent).sort(), ['A1', 'A2']);
    assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free']);
    console.log(`live lock kept through ${samples} samples, load ${os.loadavg()[0].toFixed(0)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A holder killed while it holds the lock, before its commit rename (its step stays in the plan) or after it (its step
// is taken): 64 more stand-ins finish well inside their 30 s lock wait, each step once, and the lock ends free.
for (const at of ['take', 'commit']) {
  test(`H2: a stand-in SIGKILLed holding the lock (at ${at}) never blocks the others, each step once`, { timeout: 300_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fakeplan-'));
    try {
      const plan = newPlan(dir, 64);
      const k = start(plan, 'K1', { FAKE_PLAN_HOLD: `${at}:120000` });
      const kind = at === 'take' ? 'held' : 'commit';
      await until(`K to hold at ${at}`, () => tokens(plan).some((t) => t.startsWith(`${kind}.${k.c.pid}.`)));
      k.c.kill('SIGKILL');
      assert.equal((await k.end).sig, 'SIGKILL');
      const t0 = Date.now();
      const all = (await Promise.all(Array.from({ length: 16 }, async (_, w) => {
        const got = [];
        for (let n = 0; n < 4; n++) got.push(await run(plan, `A${w * 4 + n + 1}`, { FAKE_PLAN_WAIT_MS: '30000' }));
        return got;
      }))).flat();
      for (const r of all) assert.equal(r.code, 0, `a stand-in failed: ${r.err}`);
      const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
      const killed = st.calls.filter((c) => c.agent === 'K1');
      assert.equal(killed.length, at === 'take' ? 0 : 1, 'the killed step counts only once its commit rename landed');
      const ids = st.calls.map((c) => c.id).filter(Boolean);
      assert.equal(ids.length, 64, 'every step taken');
      assert.equal(new Set(ids).size, 64, `none twice: ${ids.join(' ')}`);
      assert.equal(st.calls.length, 64 + killed.length, 'one call per live stand-in');
      assert.deepEqual(fs.readdirSync(`${plan}.locks`), ['free'], 'the lock ends free, the killed holder\'s files gone');
      console.log(`killed at ${at}: 64 stand-ins done in ${Date.now() - t0} ms, load ${os.loadavg()[0].toFixed(0)}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
