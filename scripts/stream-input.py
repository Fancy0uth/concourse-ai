"""In-memory input for check-speech-stream.mjs only, never an audio export."""
from contextlib import redirect_stdout
from hashlib import sha256
import base64
import json
from pathlib import Path
import runpy
import sys

import numpy as np

if __name__ != "__main__" or not __debug__ or sys.stdout.isatty() or sys.argv[1:] not in ([], ["--quick"]):
    raise SystemExit("Use npm run test:quality:stream")

folder = Path(__file__).resolve().parent
public = runpy.run_path(str(folder / 'check-corpus.py'))
station = runpy.run_path(str(folder / 'station-audio.py'))
with redirect_stdout(sys.stderr):
    public['prepare'](False)
noise = station['load_track']()

# Choose without inspecting duration, recognition scores or demographic data.
# One recording per normalized prompt. Archive order cannot change selection.
labels = {}
for row in (public['DATA'] / 'test.tsv').read_text('utf8').splitlines():
    _, name, sentence, *_ = row.split('\t')
    labels[name.removesuffix('.wav')] = public['normalize'](sentence)
seed = 'livex-fleurs-rtc-1/'
ranked = sorted(labels, key=lambda k: sha256((seed+k).encode('ascii')).digest())
seen, chosen = set(), {}
for key in ranked:
    if labels[key] not in seen:
        chosen[key] = len(chosen)
        seen.add(labels[key])
    if len(chosen) == (2 if '--quick' in sys.argv else 48):
        break
records = []
for key, ref, audio in public['clips']():
    if key not in chosen:
        continue
    assert public['normalize'](ref) == labels[key]
    offset, mixed = station['mix'](noise, key, audio, 10)
    position = chosen.pop(key)
    for level, signal in [(None, audio), (10, mixed)]:
        pcm = np.rint(np.clip(signal * 32768, -32768, 32767)).astype('<i2').tobytes()
        records.append(dict(position=position, record=key, reference=labels[key], samples=len(audio),
                            snrDb=level, offset=offset if level else None, sha256=sha256(pcm).hexdigest(),
                            pcm=base64.b64encode(pcm).decode('ascii')))
assert not chosen
records.sort(key=lambda r: (r['position'], (r['snrDb'] is not None) != bool(r['position'] % 2)))
# The reference is for the local scorer. It never reaches Chrome or WebRTC.
sys.stdout.buffer.write(json.dumps(dict(seed=seed, revision=public['REVISION'],
                                       stationSha256=station['SOURCE'], rows=records),
                                   separators=(',', ':')).encode('ascii'))
