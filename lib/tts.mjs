// Read-aloud for the page : the speaker button on every message.
//
// Three voices, picked on the TTS page under Engine (state.tts):
//   browser  the browser's own speechSynthesis      runs on the device that shows the page
//   voca     tiny-voca, in the browser (TSVG player) ~32 MB once, then offline
//   kokoro   Kokoro on this Mac                      the page asks POST /api/tts, this file runs it
//
// Kokoro: one long-lived Python worker (bin/tts-kokoro.py), started on the first request and
// stopped after IDLE_MS without one. Every answer is a WAV on disk (state/tts/<hash>.wav) keyed by
// voice + speed + parts, so the same message read twice is never voiced twice.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { ROOT } from './config.mjs';

export const PROVIDERS = ['browser', 'voca', 'kokoro'];
export const DEFAULT = { provider: 'browser', voice: null, rate: 1 };
export const MAX_PARTS = 400;
export const MAX_CHARS = 20_000;
const IDLE_MS = 5 * 60_000;
const JOB_MS = 180_000;
const MODEL_FILES = ['kokoro-v1.0.onnx', 'voices-v1.0.bin'];

// Where Kokoro lives on this Mac: the TSVG toolchain's own venv and models, or the older explainer ones.
export function kokoroSetup(env = process.env) {
  const home = os.homedir();
  const cache = env.TSVG_CACHE || path.join(home, '.cache', 'tsvg');
  const pys = [env.JO_KOKORO_PYTHON, env.TSVG_PYTHON, path.join(cache, 'py', 'venv', 'bin', 'python'), path.join(home, '.cache/explainer-video/py/venv/bin/python')].filter(Boolean);
  const dirs = [env.JO_KOKORO_DIR, env.TSVG_KOKORO_DIR, path.join(cache, 'kokoro'), path.join(home, '.cache/explainer-video/py/models'), path.join(home, '.config/cutaway/kokoro')].filter(Boolean);
  const python = pys.find((p) => fs.existsSync(p)) ?? null;
  const models = dirs.find((d) => MODEL_FILES.every((f) => fs.existsSync(path.join(d, f)))) ?? null;
  const why = !python ? 'no Python with kokoro_onnx: run `tsvg setup voice`' : !models ? 'no Kokoro model files: run `tsvg setup voice`' : null;
  return { ok: !why, python, models, why };
}

export function settingsOf(state) {
  const t = state.tts ?? {};
  return { provider: PROVIDERS.includes(t.provider) ? t.provider : DEFAULT.provider, voice: t.voice ?? null, rate: Number(t.rate) > 0 ? Number(t.rate) : 1 };
}

// The `tts.set` command (the owner; orch-wide on the engine, lib/server.mjs): which voice reads messages aloud.
export function setSettings(state, a) {
  const cur = settingsOf(state);
  const provider = a.provider ?? cur.provider;
  if (!PROVIDERS.includes(provider)) throw new Error(`provider is one of ${PROVIDERS.join(', ')}`);
  const voice = a.voice === undefined ? (provider === cur.provider ? cur.voice : null) : a.voice ? String(a.voice).slice(0, 120) : null;
  const rate = a.rate === undefined ? cur.rate : Math.min(2, Math.max(0.5, Number(a.rate) || 1));
  state.tts = { provider, voice, rate };
  return state.tts;
}

export function hashOf(voice, speed, parts) {
  return crypto.createHash('sha1').update(JSON.stringify(['kokoro', voice, speed, parts])).digest('hex').slice(0, 20);
}

export function cleanParts(parts) {
  if (!Array.isArray(parts) || !parts.length) throw new Error('parts: a list of texts');
  if (parts.length > MAX_PARTS) throw new Error(`at most ${MAX_PARTS} parts`);
  const out = parts.map((p) => String(p ?? '').replace(/\s+/g, ' ').trim());
  if (out.reduce((n, p) => n + p.length, 0) > MAX_CHARS) throw new Error(`at most ${MAX_CHARS} characters`);
  if (!out.some(Boolean)) throw new Error('nothing to say');
  return out;
}

// Keep the newest KEEP answers on disk; older ones are voiced again if asked.
const KEEP = 400;
export function prune(dir, keep = KEEP) {
  const wavs = fs.readdirSync(dir).filter((f) => /^[a-f0-9]{20}\.wav$/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const { f } of wavs.slice(keep)) { fs.rmSync(path.join(dir, f), { force: true }); fs.rmSync(path.join(dir, f.replace(/\.wav$/, '.json')), { force: true }); }
}

export function createKokoro({ dir, setup = kokoroSetup, script = path.join(ROOT, 'bin', 'tts-kokoro.py') }) {
  let proc = null, ready = null, voices = null, idle = null, seq = 0;
  const waiting = new Map();
  const inflight = new Map(); // hash -> promise: two taps on the same message share one job

  function stop() {
    clearTimeout(idle); idle = null;
    if (proc) { proc.kill(); proc = null; }
    ready = null;
  }
  function touch() { clearTimeout(idle); idle = setTimeout(stop, IDLE_MS); idle.unref?.(); }

  function start() {
    if (ready) return ready;
    const s = setup();
    if (!s.ok) return Promise.reject(new Error(s.why));
    ready = new Promise((resolve, reject) => {
      const p = spawn(s.python, [script], { env: { ...process.env, KOKORO_DIR: s.models }, stdio: ['pipe', 'pipe', 'pipe'] });
      proc = p;
      let err = '';
      p.stderr.on('data', (b) => { err = (err + b).slice(-2000); });
      p.on('error', (e) => { stop(); reject(e); });
      p.on('exit', (code) => {
        if (proc === p) { proc = null; ready = null; }
        const e = new Error(`Kokoro stopped (${code}): ${err.trim().split('\n').pop() ?? ''}`);
        for (const w of waiting.values()) w.reject(e);
        waiting.clear();
        reject(e);
      });
      readline.createInterface({ input: p.stdout }).on('line', (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.ready) { voices = m.voices; return resolve(); }
        const w = waiting.get(m.id);
        if (!w) return;
        waiting.delete(m.id);
        m.error ? w.reject(new Error(m.error)) : w.resolve(m);
      });
    });
    return ready;
  }

  async function job(parts, voice, speed, out) {
    await start();
    touch();
    const id = `j${++seq}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { waiting.delete(id); reject(new Error('Kokoro took too long')); }, JOB_MS);
      waiting.set(id, { resolve: (m) => { clearTimeout(t); touch(); resolve(m); }, reject: (e) => { clearTimeout(t); reject(e); } });
      proc.stdin.write(JSON.stringify({ id, parts, voice, speed, out }) + '\n');
    });
  }

  return {
    status() { const s = setup(); return { ok: s.ok, why: s.why, running: !!proc, voices }; },
    async voices() { await start(); touch(); return voices; },
    // -> { hash, durs }: the WAV is at file(hash)
    async speak({ parts, voice, speed = 1 }) {
      parts = cleanParts(parts);
      voice = String(voice || 'af_heart').replace(/[^a-z_]/g, '') || 'af_heart';
      speed = Math.min(2, Math.max(0.5, Number(speed) || 1));
      const hash = hashOf(voice, speed, parts);
      const wav = path.join(dir, `${hash}.wav`), meta = path.join(dir, `${hash}.json`);
      if (fs.existsSync(wav) && fs.existsSync(meta)) return { hash, durs: JSON.parse(fs.readFileSync(meta, 'utf8')).durs, cached: true };
      if (!inflight.has(hash)) {
        inflight.set(hash, (async () => {
          fs.mkdirSync(dir, { recursive: true });
          const tmp = `${wav}.${process.pid}.tmp.wav`;
          try {
            const m = await job(parts, voice, speed, tmp);
            fs.renameSync(tmp, wav);
            fs.writeFileSync(meta, JSON.stringify({ voice, speed, durs: m.durs, at: new Date().toISOString() }));
            prune(dir);
            return { hash, durs: m.durs, cached: false };
          } finally { fs.rmSync(tmp, { force: true }); inflight.delete(hash); }
        })());
      }
      return inflight.get(hash);
    },
    file(hash) { return /^[a-f0-9]{20}$/.test(hash) ? path.join(dir, `${hash}.wav`) : null; },
    stop,
  };
}
