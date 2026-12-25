"""Standalone render throughput with speech poses. Do not run alongside RTC timing."""
from pathlib import Path
from time import perf_counter
import argparse
import json
import math
import os
import sys

import numpy as np
import soundfile as sf

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "media"))
os.environ.setdefault("LIVEX_RUNTIME", str(Path.cwd().resolve()))


def measure(engine_id, engine, samples):
    start = perf_counter()
    motion = np.ascontiguousarray(engine.pose(samples))
    pose_ms = round(1000 * (perf_counter() - start), 2)
    assert motion.ndim == 2 and len(motion) >= 15 and np.isfinite(motion).all()
    assert float(np.std(motion, axis=0).max()) > 0.001
    # Force the same head position with two distinct expressions. The idle
    # cache is never used in the timed loop. Both paths return CPU pixels.
    index = int(np.argmax(np.linalg.norm(motion - motion[0], axis=1)))
    original = engine.frame(0, motion[0])
    distinct = engine.frame(0, motion[index])
    assert original.shape == distinct.shape == (620, 480, 3)
    changed = int(np.count_nonzero(np.any(original != distinct, axis=2)))
    assert changed > 100, "Need distinct expressions at the same position"
    for i in range(30):
        engine.frame(i, motion[i % len(motion)])
    timings = []
    ticks = perf_counter()
    for i in range(600):
        t = perf_counter()
        engine.frame(i, motion[i % len(motion)])
        timings.append((perf_counter() - t) * 1000)
    elapsed = perf_counter() - ticks
    def nearest(p):
        return round(sorted(timings)[math.ceil(len(timings) * p) - 1], 3)
    return {
        "engine": engine_id, "backend": str(engine.device), "width": 480, "height": 620,
        "poses": len(motion), "poseMs": pose_ms, "changedPixels": changed,
        "warmupFrames": 30, "frames": len(timings), "seconds": round(elapsed, 4),
        "renderFps": round(len(timings) / elapsed, 2), "renderP50Ms": nearest(.5),
        "renderP95Ms": nearest(.95), "frameMs": [round(t, 3) for t in timings],
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--with-lite", action="store_true")
    args = ap.parse_args()
    if args.with_lite:
        from avatar import Avatar
    from rig import LamAvatar
    from speech import RATE, Speech

    root = Path(os.environ["LIVEX_RUNTIME"]).resolve() / "models"
    voice = os.environ.get("LIVEX_TEST_VOICE")
    if voice:
        pcm, rate = sf.read(Path(voice) / "manual.wav", dtype="float32")
        assert rate == RATE and pcm.ndim == 1
    else:
        pcm = Speech(root).synthesize("雨伞借还柜的解锁口令是什么？", "zh")
    engines = [("lam_audio", LamAvatar)]
    if args.with_lite:
        engines.append(("lite_avatar", Avatar))
    results = []
    for name, factory in engines:
        engine = factory(root)
        try:
            result = measure(name, engine, pcm)
            result["inputSeconds"] = round(len(pcm) / RATE, 3)
            results.append(result)
            print({k: v for k, v in result.items() if k != "frameMs"}, flush=True)
        finally:
            if hasattr(engine, "worker"):
                engine.worker.shutdown()
            del engine
    if os.environ.get("LIVEX_EVIDENCE"):
        out = Path(os.environ["LIVEX_EVIDENCE"])
        out.mkdir(parents=True, exist_ok=True)
        (out / "render-only.json").write_text(json.dumps(results, indent=2), encoding="utf8")
