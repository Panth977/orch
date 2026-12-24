// Read-aloud (lib/tts.mjs): the voice setting, the Kokoro worker (faked by test/tts-worker.mjs), the disk cache.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { newState } from '../lib/store.mjs';
import { cleanParts, createKokoro, prune, settingsOf } from '../lib/tts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fake = () => ({ ok: true, python: process.execPath, models: '/nowhere', why: null });

test('tts.set: The owner picks the voice; agents may not; a new provider drops the old voice', () => {
  const s = newState({ major: 5 });
  assert.deepEqual(settingsOf(s), { provider: 'browser', voice: null, rate: 1 });
  apply(s, 'tts.set', { provider: 'kokoro', voice: 'af_heart', rate: 1.2 }, { kind: 'owner' });
  assert.deepEqual(s.tts, { provider: 'kokoro', voice: 'af_heart', rate: 1.2 });
  apply(s, 'tts.set', { provider: 'voca' }, { kind: 'owner' });
  assert.deepEqual(s.tts, { provider: 'voca', voice: null, rate: 1.2 });
  apply(s, 'tts.set', { rate: 9 }, { kind: 'main' });
  assert.equal(s.tts.rate, 2);
  assert.throws(() => apply(s, 'tts.set', { provider: 'sarvam' }, { kind: 'owner' }), /provider is one of/);
  s.agents.push({ id: 'A1', role: 'developer', token: 't' });
  assert.throws(() => apply(s, 'tts.set', { provider: 'kokoro' }, { kind: 'agent', id: 'A1', role: 'developer' }), /only the owner/);
});

test('cleanParts: limits', () => {
  assert.deepEqual(cleanParts(['  Hello\n there ', 'x']), ['Hello there', 'x']);
  assert.throws(() => cleanParts([]), /parts/);
  assert.throws(() => cleanParts(['', ' ']), /nothing to say/);
  assert.throws(() => cleanParts(['a'.repeat(20_001)]), /characters/);
});

test('kokoro: voices once, one job per text, the second ask comes from disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jo-tts-'));
  const k = createKokoro({ dir, setup: fake, script: path.join(HERE, 'tts-worker.mjs') });
  try {
    assert.deepEqual(await k.voices(), ['af_heart', 'am_adam']);
    const [a, b] = await Promise.all([k.speak({ parts: ['Hello there.'], voice: 'am_adam' }), k.speak({ parts: ['Hello there.'], voice: 'am_adam' })]);
    assert.equal(a.hash, b.hash);
    assert.equal(a.cached, false);
    assert.ok(fs.existsSync(k.file(a.hash)));
    assert.equal(a.durs.length, 1);
    const c = await k.speak({ parts: ['Hello there.'], voice: 'am_adam' });
    assert.equal(c.cached, true);
    const d = await k.speak({ parts: ['Hello there.'], voice: 'am_adam', speed: 1.5 });
    assert.notEqual(d.hash, a.hash);
    await assert.rejects(k.speak({ parts: ['FAIL now'] }), /bad text/);
    assert.equal(k.file('../../etc/passwd'), null);
    assert.equal(k.status().running, true);
  } finally { k.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('kokoro: not set up says how to fix it', async () => {
  const k = createKokoro({ dir: os.tmpdir(), setup: () => ({ ok: false, why: 'no Kokoro model files: run `tsvg setup voice`' }) });
  await assert.rejects(k.speak({ parts: ['hi'] }), /tsvg setup voice/);
  assert.equal(k.status().ok, false);
});

test('prune keeps the newest clips', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jo-tts-'));
  try {
    for (let i = 0; i < 5; i++) {
      const h = String(i).padStart(20, 'a');
      fs.writeFileSync(path.join(dir, `${h}.wav`), 'x');
      fs.writeFileSync(path.join(dir, `${h}.json`), '{}');
      fs.utimesSync(path.join(dir, `${h}.wav`), 1000 + i, 1000 + i);
    }
    prune(dir, 2);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).sort(), ['aaaaaaaaaaaaaaaaaaa3.wav', 'aaaaaaaaaaaaaaaaaaa4.wav']);
    assert.equal(fs.readdirSync(dir).length, 4);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
