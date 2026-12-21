// Voice notes the owner records in a chat : agents cannot listen, so each one is written out on this Mac with
// whisper.cpp (no cloud) and the text goes with the message. ffmpeg turns any recording into 16 kHz mono WAV first.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AUDIO = /\.(webm|ogg|oga|m4a|mp3|wav|aac|mp4a|opus)$/i;
const run = (bin, args, ms) => new Promise((ok, no) => execFile(bin, args, { timeout: ms, maxBuffer: 8 << 20 }, (e, out, err) => (e ? no(new Error(String(err || e.message).trim().split('\n').slice(-2).join(' '))) : ok(out))));

export function sttReady(cfg) {
  return !!(cfg.whisperBin && fs.existsSync(cfg.whisperBin) && cfg.whisperModel && fs.existsSync(cfg.whisperModel) && cfg.ffmpegBin && fs.existsSync(cfg.ffmpegBin));
}

/** The words of a recording, or null when this Mac cannot transcribe. Writes them next to it as <file>.txt. */
export async function transcribe(cfg, file) {
  if (!sttReady(cfg)) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-stt-'));
  try {
    const wav = path.join(tmp, 'a.wav');
    await run(cfg.ffmpegBin, ['-nostdin', '-loglevel', 'error', '-y', '-i', file, '-ar', '16000', '-ac', '1', wav], 120_000);
    await run(cfg.whisperBin, ['-m', cfg.whisperModel, '-f', wav, '-nt', '-np', '-otxt', '-of', path.join(tmp, 'a')], 300_000);
    const text = fs.readFileSync(path.join(tmp, 'a.txt'), 'utf8').replace(/\s+/g, ' ').trim();
    fs.writeFileSync(`${file}.txt`, text);
    return text;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
