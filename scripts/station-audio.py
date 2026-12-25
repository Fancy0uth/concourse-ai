"""Mix the synthetic gate and clarification utterances with a pinned DEMAND station track.

Only the local browser test receives audio. Do not pipe the output to a file.
Source and usage restrictions are in media/THIRD_PARTY.md.
"""
import base64
from hashlib import file_digest, sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from zipfile import ZipFile

import numpy as np
import soundfile as sf

from recognition_cases import GATES, GATE_SPEAKERS, SPELL

SOURCE = "f19565b7b1d089bd89cb0d7178af77b052b59a15502229424fe36ddc9d379f1b"


def load_track():
    archive = Path(os.environ["LIVEX_STATION"]).resolve()
    assert not archive.is_relative_to(Path(__file__).resolve().parents[1])
    assert archive.stat().st_size == 119441094
    with archive.open("rb") as f:
        assert file_digest(f, "sha256").hexdigest() == SOURCE
        with ZipFile(f) as z:
            track = z.read("PSTATION/ch01.wav")
    noise, rate = sf.read(BytesIO(track), dtype="float32")
    assert noise.shape == (4800064,) and rate == 16000 and np.isfinite(noise).all()
    return noise[:300*rate]


def rms(data):
    return float(np.sqrt(np.mean(np.square(data, dtype="float64"))))


def mix(noise, key, x, snr):
    # Same segment of the track at both levels, before WebRTC compression.
    seed = sha256(("livex-station-1/" + key).encode()).digest()[:8]
    offset = int.from_bytes(seed, "big") % (len(noise) - len(x) + 1)
    part = noise[offset:offset+len(x)]
    centered = part - np.mean(part)
    assert rms(centered) > 0.000001 and rms(x) > 0.000001
    added = centered * (rms(x) / rms(centered) * 10.**(-snr/20.))
    assert abs(20.*np.log10(rms(x)/rms(added)) - snr) < .001
    y = x + added
    y = y * min(1., .95 / max(.001, float(np.max(np.abs(y)))))
    assert np.isfinite(y).all()
    return offset, np.asarray(y, dtype="float32")


def generate(folder, cases, count, noise, snr):
    folder = folder.resolve()
    assert not folder.is_relative_to(Path(__file__).resolve().parents[1])
    manifest = json.loads((folder / "manifest.json").read_text("utf8"))
    expected = {f"{v}-{group}-{n:02}": ref for v in GATE_SPEAKERS
                for group, refs in cases.items() for n, ref in enumerate(refs)}
    assert len(manifest) == len(expected) == count
    for row in manifest:
        key = row["key"]
        assert expected.pop(key) == row["reference"]
        path = (folder / (key + ".wav")).resolve()
        assert path.parent == folder and path.stat().st_size < 1024*1024
        wav = path.read_bytes()
        assert sha256(wav).hexdigest() == row["sha256"]
        x, rate = sf.read(BytesIO(wav), dtype="float32")
        assert rate == 16000 and x.ndim == 1 and rate//2 < len(x) < rate*12
        start, mixed = mix(noise, key, x, snr)
        stream = BytesIO()
        sf.write(stream, mixed, rate, format="WAV", subtype="PCM_16")
        payload = stream.getvalue()
        yield dict(key=key, offset=start, samples=len(x), source=row["sha256"],
                   digest=sha256(payload).hexdigest(), audio=base64.b64encode(payload).decode("ascii"))


if __name__ == "__main__":
    if not __debug__ or sys.stdout.isatty() or len(sys.argv) != 2:
        raise SystemExit("Use npm run test:quality:routes -- --station=5")
    snr = int(sys.argv[1])
    assert snr in (5, 15)
    samples = Path(os.environ["LIVEX_GATE_FIXTURES"])
    background = load_track()
    data = list(generate(samples, GATES, 96, background, snr))
    data.extend(generate(samples / "spelling-v1", SPELL, 18, background, snr))
    sys.stdout.buffer.write(json.dumps(dict(archive=SOURCE, rows=data), separators=(",", ":")).encode("ascii"))
