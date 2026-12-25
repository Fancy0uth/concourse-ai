"""Measure A/V transport skew against the sender, not perceptual lip accuracy."""
import json
from pathlib import Path
import sys

import av
import numpy as np


def align(source, received):
    # The recording starts after the RTP clock. Match the acoustic energy /
    # mouth brightness traces separately and subtract their offsets.
    a, b = np.array(source).T
    c, d = np.array(received).T
    scale = max(np.std(d), 1e-8)
    d = (d - np.mean(d)) / scale
    deltas = np.arange(-400, 2001)
    score = []
    for ms in deltas:
        x = np.interp(c + ms, a, b)
        x = (x - np.mean(x)) / max(np.std(x), 1e-8)
        score.append(np.mean(x * d))
    i = int(np.argmax(score))
    return {"offsetMs": int(deltas[i]), "correlation": round(float(score[i]), 3)}


def measure(base):
    source = json.loads(base.with_suffix(".trace").read_text(encoding="utf-8"))
    audio, video = [], []
    y = 330 if base.name.startswith("lam_audio") else 264
    with av.open(str(base.with_suffix(".webm"))) as recording:
        for frame in recording.decode():
            if frame.time is None:
                continue
            if isinstance(frame, av.AudioFrame):
                pcm = frame.to_ndarray().astype(np.float32)
                # Chrome records 60 ms Opus packets. Compare on the sender's
                # 20 ms audio grid to avoid a systematic 20 ms center offset.
                step = frame.sample_rate // 50
                for i in range(0, frame.samples - step + 1, step):
                    block = pcm[..., i:i+step]
                    audio.append((frame.time * 1000 + i * 1000 / frame.sample_rate,
                                  float(np.sqrt(np.mean(block**2)))))
            else:
                pixels = frame.to_ndarray(format="bgr24")
                video.append((frame.time * 1000, float(np.mean(pixels[y-29:y+29, 193:305, 1]))))
    assert len(audio) > 80 and len(video) > 50
    a = align(source["audio"], audio)
    v = align(source["video"], video)
    result = {"audio": a, "video": v, "absoluteSkewMs": abs(a["offsetMs"] - v["offsetMs"]),
              "decodedFrames": len(video), "audio20msBlocks": len(audio),
              "decodedFps": round((len(video) - 1) * 1000 / (video[-1][0] - video[0][0]), 1)}
    print("Receiver A/V", result)
    if "observed" in source:
        samples = source["observed"]
        a_live = align(source["audio"], samples["audio"])
        v_live = align(source["video"], samples["video"])
        result["browser"] = {"audio": a_live, "video": v_live,
                             "absoluteSkewMs": abs(a_live["offsetMs"] - v_live["offsetMs"])}
        print("WebAudio vs display", result["browser"])
    base.with_suffix(".sync.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    if min(a["correlation"], v["correlation"]) < 0.64:
        raise ValueError("Recording correlation too low for an offset estimate")


if __name__ == "__main__":
    measure(Path(sys.argv[1]))
