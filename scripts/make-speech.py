"""Generate deterministic local test speech as a virtual microphone source."""
from pathlib import Path
import sys
import time
import json
import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "media"))
from speech import RATE, Speech

def generate(out):
    out.mkdir(exist_ok=True, parents=True)
    speech = Speech(Path("models").resolve())
    rows = {}
    rng = np.random.default_rng(42)
    for name, lang, text in (
        ("cafe", "zh", "请问咖啡店在哪里？"),
        ("lounge", "zh", "我想去贵宾休息室。"),
        ("gate", "zh", "B十二登机口怎么走？"),
        ("stock", "zh", "请问跑鞋还有库存吗？"),
        ("manual", "zh", "雨伞借还柜的解锁口令是什么？"),
        ("en-shop", "en", "Where is the nearest coffee shop?"),
        ("en-price", "en", "How much is this jacket?"),
        ("en-airport", "en", "Where is the airport?"),
        ("en-gate", "en", "How do I get to the boarding gate?"),
    ):
        start = time.monotonic()
        data = speech.synthesize(text, lang)
        duration = time.monotonic() - start
        noisy = data + rng.normal(0, np.sqrt(np.mean(data ** 2)) / 10, data.shape).astype("float32")
        decoded = speech.recognize(data)
        degraded = speech.recognize(noisy)
        print(name, round(duration, 3), decoded, degraded, flush=True)
        sf.write(out / (name + ".wav"), data, RATE)
        sf.write(out / (name + "-noise.wav"), noisy, RATE)
        rows[name] = dict(lang=lang, reference=text, decoded=decoded[0], noise20dB=degraded[0],
                          ttsMs=round(duration * 1000), lengthMs=round(len(data) * 1000 / RATE))
    sf.write(out / "silence.wav", rng.normal(0, 0.015, RATE * 3), RATE)
    (out / "speech.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")

if __name__ == "__main__":
    generate(Path(sys.argv[1]))
