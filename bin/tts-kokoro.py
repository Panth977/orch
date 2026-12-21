"""Kokoro text to speech on this Mac, for the page's speaker button (lib/tts.mjs).

A long-lived worker: one JSON job per stdin line, one JSON answer per stdout line.
  in:  {"id", "parts": [text, ...], "voice", "speed", "out"}   (out: the WAV file to write)
  out: {"id", "durs": [seconds per part], "rate"}  or  {"id", "error"}
Parts are voiced one by one and joined with a short pause, so the page knows where each part starts.
Model files: $KOKORO_DIR (kokoro-v1.0.onnx + voices-v1.0.bin, the same files `tsvg setup voice` downloads).
"""
import json, os, sys

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

GAP = 0.18  # seconds of silence between parts
LANG = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "j": "ja", "p": "pt-br", "z": "cmn"}


def main():
    d = os.environ["KOKORO_DIR"]
    k = Kokoro(os.path.join(d, "kokoro-v1.0.onnx"), os.path.join(d, "voices-v1.0.bin"))
    print(json.dumps({"ready": True, "voices": sorted(k.get_voices())}), flush=True)
    for line in sys.stdin:
        if not line.strip():
            continue
        job = json.loads(line)
        try:
            voice = job.get("voice") or "af_heart"
            lang = LANG.get(voice[:1], "en-us")
            chunks, durs, rate = [], [], 24000
            for t in job["parts"]:
                t = t.strip()
                if not t:
                    durs.append(0.0)
                    continue
                s, rate = k.create(t, voice=voice, speed=float(job.get("speed") or 1.0), lang=lang)
                chunks.append(s)
                chunks.append(np.zeros(int(GAP * rate), dtype=s.dtype))
                durs.append(len(s) / rate + GAP)
            audio = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)
            sf.write(job["out"], audio, rate)
            print(json.dumps({"id": job["id"], "durs": durs, "rate": rate}), flush=True)
        except Exception as e:  # one bad job must not kill the worker
            print(json.dumps({"id": job.get("id"), "error": str(e)[:300]}), flush=True)


if __name__ == "__main__":
    main()
