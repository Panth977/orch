// A stand-in for bin/tts-kokoro.py in tests: the same line protocol, a silent WAV per job.
import fs from 'node:fs';
import readline from 'node:readline';

console.log(JSON.stringify({ ready: true, voices: ['af_heart', 'am_adam'] }));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const job = JSON.parse(line);
  if (job.parts.some((p) => p.startsWith('FAIL'))) return console.log(JSON.stringify({ id: job.id, error: 'bad text' }));
  fs.writeFileSync(job.out, Buffer.alloc(64));
  console.log(JSON.stringify({ id: job.id, durs: job.parts.map((p) => p.length / 15), rate: 24000 }));
});
