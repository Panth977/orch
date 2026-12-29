// The safety net (1.9.0 N1-N12, B1-B5): what finished agents and tests left in the temp folders goes, and the build
// cache stays under the owner's cap. Agents clean up after themselves (roles/_common.md); this is the backstop.
//
//   Agent folders   a direct child of a temp root named A<n> (1 to 9 digits), a real folder of the engine's user, whose
//                   id belongs to agents of home or a project the engine holds, every one of them done, failed or
//                   stopped, the newest end at least 30 min ago, nothing inside changed for 30 min, and no open item
//                   (question, room talk, remark, R&D message, release operation, owner-test run) naming a path in it.
//   Test folders    a direct child named orch-test-*, a real folder of the engine's user, nothing inside changed for
//                   6 h, never the one holding the engine's own ORCH_HOME.
//   Build cache     the regular files of CACHE_DIRS (lib/runner.mjs) over buildCacheGB: oldest first down to 90% of
//                   it, never a file changed in the last 10 min; links removed as links; emptied folders removed.
//
// Temp roots: /tmp and os.tmpdir() (one when they are the same folder). The tests-only JO_CLEANUP_ROOT replaces both
// and puts the cache at <root>/cache; an engine whose ORCH_HOME is in a temp root without it sweeps nothing (K7), so
// a test's engine never touches the real temp folders or ~/.cache.
//
// When: JO_CLEANUP_FIRST_MS after start (5 min), then every JO_CLEANUP_EVERY_MS (30 min); one sweep at a time (one
// due while another runs is skipped). The walk and every removal run in a worker thread, so the engine keeps
// answering; a stop ends the worker at once.
//
// A same-id agent starting during a removal (N7): the decision is one synchronous step on the engine's thread (read
// the agents and open items of every scope again, then rename the folder aside to .orch-cleanup-<name>-<random> in the
// same temp root); only the renamed folder is deleted. An agent that starts after the rename makes a fresh folder and
// finds nothing old; one that starts before is in the state and keeps the folder. JO_CLEANUP_PAUSE_MS (tests only)
// holds the sweep between the rename and the delete. What a stop or an unremovable item left aside is finished at the
// next sweep, with one K8 line naming the folder it was (1.10.0 K2: it went with no line, F214); it is never mixed into
// a folder an agent uses.
//
// The net writes only engine.log, the lines K1-K8 (safety-net.html N10); a sweep that removes nothing writes nothing,
// and every removal writes exactly one line. K3 (a folder holding another file system) is written once per folder per
// engine start (1.10.0 K1: it came at every sweep, F213).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';

export const KB = 1e3;
export const MB = 1e6;
export const GB = 1e9;
const MIN = 60_000;
export const AGENT_GRACE_MS = 30 * MIN; // N5: ended and unchanged this long
export const TEST_GRACE_MS = 6 * 60 * MIN; // N8
export const CACHE_RECENT_MS = 10 * MIN; // B3: a build may be writing it
const AGENT_NAME = /^A\d{1,9}$/;
const TEST_NAME = /^orch-test-/;
const ASIDE = '.orch-cleanup-';
const ASIDE_NAME = /^\.orch-cleanup-(.+)-[0-9a-f]{12}$/; // the name the folder had: aside() adds 6 random bytes in hex
const ENDED = ['done', 'failed', 'stopped'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** N10 sizes: one decimal from 1 GB (3.2 GB), whole MB from 1 MB (12 MB), else whole KB (48 KB). */
export function fmtSize(b) {
  if (b >= GB) return `${(b / GB).toFixed(1)} GB`;
  if (b >= MB) return `${Math.round(b / MB)} MB`;
  return `${Math.round(b / KB)} KB`;
}
/** N10 times: day, short month, 24-hour (28 Dec 18:04), the engine's local time. */
export function fmtWhen(ms) {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
/** A tests-only number: unset, not a number or out of range gives the default (N11). */
export function envNum(env, name, def, lo, hi) {
  const raw = env[name];
  if (raw == null || String(raw).trim() === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
}
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** The temp roots (N1, N11): [{ shown, real }] and the cache folders, from the environment. */
export function rootsOf(env = process.env, cacheDirs = []) {
  if (env.JO_CLEANUP_ROOT && String(env.JO_CLEANUP_ROOT).trim()) {
    const shown = path.resolve(String(env.JO_CLEANUP_ROOT).trim());
    return { test: true, roots: [{ shown, real: realOr(shown) }], cacheDirs: [path.join(shown, 'cache')] };
  }
  const roots = [];
  for (const p of ['/tmp', os.tmpdir()]) {
    const shown = path.resolve(p);
    const real = realOr(shown);
    if (!roots.some((r) => r.real === real)) roots.push({ shown, real }); // /tmp and /private/tmp: counted once
  }
  return { test: false, roots, cacheDirs };
}

// The worker: every file system walk and removal. lstat only, so a link is never followed; never into another file
// system. CommonJS, evaluated from this string (no file to find at run time).
const WORKER = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const mounts = new Set(workerData.mounts || []);
const uid = workerData.uid;
const other = (st) => uid != null && st.uid !== uid;
const isMount = (p, st, dev) => st.dev !== dev || mounts.has(p);
const ops = {
  // The direct children of a temp root: name, real folder or not, owner.
  list({ dir }) {
    let names; try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const name of names) { try { const st = fs.lstatSync(path.join(dir, name)); out.push({ name, dir: st.isDirectory(), link: st.isSymbolicLink(), uid: st.uid, ino: st.ino }); } catch {} }
    return out;
  },
  // Size of the regular files, newest modification time (the folder itself included), another file system inside.
  walk({ dir }) {
    let top; try { top = fs.lstatSync(dir); } catch (e) { return { ok: false }; }
    if (!top.isDirectory()) return { ok: false };
    let bytes = 0, newest = top.mtimeMs;
    const stack = [dir];
    try {
      while (stack.length) {
        const d = stack.pop();
        for (const name of fs.readdirSync(d)) {
          const p = path.join(d, name);
          const st = fs.lstatSync(p);
          if (st.mtimeMs > newest) newest = st.mtimeMs;
          if (st.isDirectory()) { if (isMount(p, st, top.dev)) return { ok: true, mount: true }; stack.push(p); }
          else if (st.isFile()) bytes += st.size;
        }
      }
    } catch { return { ok: false }; } // vanished or unreadable part way: cannot tell (N12)
    return { ok: true, mount: false, bytes, newest, ino: top.ino };
  },
  // Removes a folder: links as links, never into another file system. freed: regular files removed; left: what stays.
  remove({ dir }) {
    let top; try { top = fs.lstatSync(dir); } catch { return { freed: 0, left: 0, err: null }; }
    let freed = 0, err = null;
    const visit = (p) => {
      let st; try { st = fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return; err = err || e.code; return; }
      if (other(st)) { err = err || 'EPERM'; return; } // another user's: it stays (N6)
      if (st.isDirectory()) {
        if (isMount(p, st, top.dev)) { err = err || 'EXDEV'; return; }
        let names; try { names = fs.readdirSync(p); } catch (e) { err = err || e.code; }
        // Swapped for a link (or another folder) while it was read: never go on through it.
        try { const again = fs.lstatSync(p); if (!again.isDirectory() || again.ino !== st.ino || again.dev !== st.dev) { err = err || 'EPERM'; return; } } catch { return; }
        for (const n of names || []) visit(path.join(p, n));
        try { fs.rmdirSync(p); } catch (e) { if (e.code !== 'ENOTEMPTY' && e.code !== 'EEXIST' && e.code !== 'ENOENT') err = err || e.code; }
        return;
      }
      try { fs.unlinkSync(p); if (st.isFile()) freed += st.size; } catch (e) { if (e.code !== 'ENOENT') err = err || e.code; }
    };
    visit(dir);
    let left = 0;
    if (fs.existsSync(dir)) {
      const stack = [dir];
      while (stack.length) {
        const d = stack.pop();
        let names = []; try { names = fs.readdirSync(d); } catch {}
        for (const n of names) { left++; try { const st = fs.lstatSync(path.join(d, n)); if (st.isDirectory() && !isMount(path.join(d, n), st, top.dev)) stack.push(path.join(d, n)); } catch {} }
      }
      if (!left) left = 1; // the folder itself
    }
    return { freed, left, err: left ? err || 'EPERM' : null };
  },
  // B3: the cache folders' regular files over cap: oldest first down to target, never one changed within recent.
  cache({ dirs, cap, target, now, recent }) {
    const items = [];
    let total = 0;
    for (const top of dirs) {
      let st; try { st = fs.lstatSync(top); } catch { continue; } // missing: counts 0, never made
      if (!st.isDirectory()) continue; // a link in place of the folder is never followed
      const stack = [top];
      while (stack.length) {
        const d = stack.pop();
        let names = []; try { names = fs.readdirSync(d); } catch { continue; }
        for (const name of names) {
          const p = path.join(d, name);
          let s; try { s = fs.lstatSync(p); } catch { continue; }
          if (s.isDirectory()) { if (s.dev === st.dev) stack.push(p); }
          else if (s.isFile()) { items.push({ p, size: s.size, m: s.mtimeMs }); total += s.size; }
          else if (s.isSymbolicLink()) items.push({ p, size: 0, m: s.mtimeMs, link: true });
        }
      }
    }
    const before = total;
    let removed = 0, freed = 0;
    const emptied = new Set();
    if (total > cap) {
      items.sort((a, b) => a.m - b.m);
      for (const it of items) {
        if (total <= target) break;
        if (now - it.m < recent) continue;
        try {
          const s = fs.lstatSync(it.p);
          if (s.mtimeMs !== it.m) continue; // changed since the walk: a build is on it
          fs.unlinkSync(it.p);
          removed++;
          emptied.add(path.dirname(it.p));
          if (!it.link) { total -= it.size; freed += it.size; }
        } catch {}
      }
      // The folders this trim emptied go, and their parents it emptied in turn; never a cache folder itself, never an
      // empty folder it did not empty (sccache may have just made it).
      const tops = new Set(dirs.map((d) => path.resolve(d)));
      for (let d of [...emptied].sort((a, b) => b.length - a.length)) {
        while (!tops.has(d) && dirs.some((t) => d.startsWith(path.resolve(t) + path.sep))) {
          try { fs.rmdirSync(d); } catch { break; }
          d = path.dirname(d);
        }
      }
    }
    return { before, after: total, removed, freed };
  },
};
parentPort.on('message', ({ id, op, args }) => {
  let result = null, error = null;
  try { result = ops[op](args); } catch (e) { error = String(e && e.message || e); }
  parentPort.postMessage({ id, result, error });
});
`;

/**
 * The net. scopes() gives every state the engine holds (home first), live, never read from disk; unreadable() the
 * ids of projects it cannot read now (K5); settings() the orch-wide settings (buildCacheGB, read at every sweep).
 * Returns { start, sweep, stop, cache }: cache() is null before the first sweep since start, else { bytes, at }.
 */
export function createCleanup({ home, env = process.env, cacheDirs = [], scopes = () => [], unreadable = () => [], settings = () => ({}), log = () => {}, onCache = () => {}, now = () => Date.now(), mounts = [] }) {
  const firstMs = envNum(env, 'JO_CLEANUP_FIRST_MS', 300_000, 0, 3_600_000);
  const everyMs = envNum(env, 'JO_CLEANUP_EVERY_MS', 1_800_000, 1000, 86_400_000);
  const pauseMs = envNum(env, 'JO_CLEANUP_PAUSE_MS', 0, 0, 60_000);
  const capBytes = envNum(env, 'JO_CLEANUP_CACHE_BYTES', null, 1, 1e12);
  const { test, roots, cacheDirs: dirs } = rootsOf(env, cacheDirs);
  const homeReal = realOr(home);
  const homeAbs = path.resolve(home);
  const off = !test && roots.some((r) => [homeReal, homeAbs].some((h) => inside(h, r.real) || inside(h, r.shown))); // N11: a test's home, no JO_CLEANUP_ROOT
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  // Every form an item may name a root by: /tmp, /private/tmp, the TMPDIR form and its real path.
  const forms = [...new Set(roots.flatMap((r) => [r.shown, r.real]))].map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  let running = false, stopped = false, said7 = false, last = null, worker = null, firstT = null, everyT = null, wakePause = null;
  let pending = new Map();
  let seq = 0;
  const keptMounts = new Set(); // K3 written this engine life, by shown path; never cleared (K1)
  const partAsides = new Set(); // K2 written for a leftover this engine life, by aside path
  const kept = (shown) => { if (keptMounts.has(shown)) return; keptMounts.add(shown); log(`cleanup: kept ${shown}: it holds another file system`); };

  // One worker per sweep, with its own list of calls: a worker that ends (the last sweep's, terminated) fails only its
  // own calls, never the next sweep's.
  function open() {
    const w = new Worker(WORKER, { eval: true, workerData: { mounts, uid } });
    const mine = new Map();
    w.unref();
    const fail = (e) => { for (const p of mine.values()) p.reject(e); mine.clear(); };
    w.on('message', ({ id, result, error }) => { const p = mine.get(id); mine.delete(id); if (!p) return; if (error) p.reject(new Error(error)); else p.resolve(result); });
    w.on('error', fail);
    w.on('exit', () => fail(new Error('cleanup stopped')));
    worker = w;
    pending = mine;
  }
  const call = (op, args) => new Promise((resolve, reject) => {
    if (stopped || !worker) return reject(new Error('cleanup stopped'));
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, args });
  });
  const pause = () => (pauseMs ? new Promise((r) => { const t = setTimeout(r, pauseMs); wakePause = () => { clearTimeout(t); r(); }; }) : null);

  const states = () => (scopes() ?? []).filter((s) => s && typeof s === 'object');
  /** The record's newest time when it has no end (N12), else null. */
  const endOf = (a) => {
    const e = Date.parse(a.ended_at ?? '');
    if (Number.isFinite(e)) return e;
    const t = [a.last_output_at, a.run_started_at, a.started_at].map((x) => Date.parse(x ?? '')).filter(Number.isFinite);
    return t.length ? Math.max(...t) : null;
  };
  /** The open items of a state (N4) and the owner-test runs still to end. */
  const openItems = (s) => [
    ...(s.questions ?? []).filter((q) => !['answered', 'withdrawn'].includes(q.status)),
    ...(s.talks ?? []).filter((t) => t.status !== 'closed'),
    ...(s.leadMessages ?? []).filter((m) => m.status === 'waiting'),
    ...(s.releases ?? []).flatMap((r) => [...(r.thread ?? []).filter((m) => m.to && m.status !== 'resolved'), ...(r.ops ?? []).filter((o) => o.status !== 'done')]),
    ...(s.ownerTests ?? []).filter((x) => x.state === 'queued' || x.state === 'running'),
  ];
  /** N3-N5 on the state as it is now: the newest end of every agent with the id, or null to keep the folder. */
  function judge(name, t) {
    const all = states();
    const ags = all.flatMap((s) => (s.agents ?? []).filter((a) => a?.id === name));
    if (!ags.length || ags.some((a) => !ENDED.includes(a.status))) return null; // unknown id, or any not ended (N2, N3)
    const ends = ags.map(endOf);
    if (ends.some((e) => e == null)) return null;
    const end = Math.max(...ends);
    if (t - end < AGENT_GRACE_MS) return null;
    // Only a digit makes it another A-folder (/tmp/A5621); a full stop, a dash or /tmp//A562 still names it: keep more.
    const named = new RegExp(`(?:${forms.join('|')})/+(?:\\./+)*${name}(?!\\d)`);
    for (const s of all) for (const it of openItems(s)) {
      if (it.agent === name && (it.state === 'queued' || it.state === 'running')) return null; // an owner-test run it asked for
      let j = ''; try { j = JSON.stringify(it); } catch { return null; }
      if (named.test(j)) return null;
    }
    return end;
  }

  /** Renames a folder aside in one synchronous step after `ok()` says it may go; null when it stays. */
  function aside(root, name, ino, ok) {
    const p = path.join(root.shown, name);
    try { const st = fs.lstatSync(p); if (!st.isDirectory() || st.ino !== ino || (uid != null && st.uid !== uid)) return null; } catch { return null; }
    if (!ok()) return null;
    const to = path.join(root.shown, `${ASIDE}${name}-${randomBytes(6).toString('hex')}`);
    try { fs.renameSync(p, to); return to; } catch { return null; }
  }
  const removedLine = (shown, r, what) => (r.left
    ? `cleanup: could not remove all of ${shown}: ${r.left} ${r.left === 1 ? 'item' : 'items'} left (${r.err}); ${fmtSize(r.freed)} freed`
    : `cleanup: removed ${shown}, ${fmtSize(r.freed)} freed (${what})`);

  async function sweep() {
    if (running || stopped) return false;
    running = true;
    try {
      if (off) { if (!said7) { said7 = true; log('cleanup: off (test home): set JO_CLEANUP_ROOT to sweep a test folder'); } return true; }
      open();
      const kids = [];
      for (const root of roots) for (const k of await call('list', { dir: root.shown })) kids.push({ root, ...k });
      const mine = (k) => k.dir && !k.link && (uid == null || k.uid === uid);
      // Leftovers of a removal cut short (a stop, an unremovable item): K8 names the folder it was; removed only in part,
      // K2 for the aside path, once per engine life (an item that cannot go would say it again every sweep).
      for (const k of kids.filter((x) => x.name.startsWith(ASIDE) && mine(x))) {
        const at = path.join(k.root.shown, k.name);
        const r = await call('remove', { dir: at });
        if (r.left) { if (!partAsides.has(at) || r.freed) { partAsides.add(at); log(removedLine(at, r, '')); } continue; }
        const was = ASIDE_NAME.exec(k.name)?.[1] ?? k.name.slice(ASIDE.length);
        log(`cleanup: removed what a stopped sweep left of ${path.join(k.root.shown, was)}, ${fmtSize(r.freed)} freed`);
      }
      // Agent folders (N2-N7): none in a sweep where a project cannot be read (N12).
      const bad = [...new Set(unreadable() ?? [])];
      for (const id of bad) log(`cleanup: agent folders skipped this sweep: project ${id} could not be read`);
      if (!bad.length) {
        for (const k of kids.filter((x) => AGENT_NAME.test(x.name) && mine(x))) {
          if (judge(k.name, now()) == null) continue;
          const shown = path.join(k.root.shown, k.name);
          const w = await call('walk', { dir: shown });
          if (!w.ok) continue;
          if (w.mount) { kept(shown); continue; }
          if (now() - w.newest < AGENT_GRACE_MS) continue;
          let end = null;
          const to = aside(k.root, k.name, w.ino, () => (end = judge(k.name, now())) != null); // N7: read again, then rename
          if (!to) continue;
          await pause();
          const r = await call('remove', { dir: to });
          if (r.left) partAsides.add(to); // its K2 is said: the next sweeps are quiet about the rest unless they free some
          log(removedLine(shown, r, `agent ${k.name} ended ${fmtWhen(end)}`));
        }
      }
      // Test folders (N8): never the one holding this engine's ORCH_HOME.
      for (const k of kids.filter((x) => TEST_NAME.test(x.name) && mine(x))) {
        const shown = path.join(k.root.shown, k.name);
        if (inside(homeReal, realOr(shown))) continue;
        const w = await call('walk', { dir: shown });
        if (!w.ok) continue;
        if (w.mount) { kept(shown); continue; }
        if (now() - w.newest < TEST_GRACE_MS) continue;
        const to = aside(k.root, k.name, w.ino, () => true);
        if (!to) continue;
        await pause();
        const r = await call('remove', { dir: to });
        if (r.left) partAsides.add(to);
        log(removedLine(shown, r, 'test folder unchanged for 6 h'));
      }
      // The build cache (B3, B5): the cap read now, in bytes for tests.
      const gb = Number(settings()?.buildCacheGB);
      const cap = capBytes ?? (Number.isInteger(gb) && gb >= 1 && gb <= 500 ? gb : 10) * GB;
      const c = await call('cache', { dirs, cap, target: cap * 0.9, now: now(), recent: CACHE_RECENT_MS });
      if (c.removed) log(`cleanup: build cache over ${capBytes != null ? fmtSize(cap) : `${cap / GB} GB`} (${fmtSize(c.before)}): removed ${c.removed} ${c.removed === 1 ? 'file' : 'files'}, ${fmtSize(c.freed)} freed, now ${fmtSize(c.after)}`);
      last = { bytes: c.after, at: new Date(now()).toISOString() };
      try { onCache(last); } catch {}
      return true;
    } catch {
      return false; // stopped part way; the next sweep finishes what was renamed aside
    } finally {
      try { worker?.terminate(); } catch {}
      worker = null;
      running = false;
    }
  }
  const run = () => { sweep().catch(() => {}); };
  return {
    start() {
      if (firstT || stopped) return;
      firstT = setTimeout(() => { run(); everyT = setInterval(run, everyMs); everyT.unref?.(); }, firstMs);
      firstT.unref?.();
    },
    sweep,
    stop() {
      stopped = true;
      clearTimeout(firstT); clearInterval(everyT);
      wakePause?.();
      try { worker?.terminate(); } catch {}
    },
    cache: () => last,
    get running() { return running; },
    roots, cacheDirs: dirs, off,
  };
}
