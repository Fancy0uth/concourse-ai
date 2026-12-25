"""Round-trip only the controlled lab utterances, no camera or real user audio."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "media"))
from speech import INTERPRETER_SEED, INTERPRETER_SPEED, RATE, Speech, resample

root = Path(sys.argv[1])
root.mkdir(exist_ok=True)
speech = Speech(Path("models").resolve())
if not speech.interpreter:
    raise RuntimeError("Install interpreter assets first")
if "--read" in sys.argv:
    out = {}
    for item in sorted(root.glob("reply-*.pcm")):
        data = np.fromfile(item, dtype="<i2").astype("float32") / 32768
        raw = resample(data, int(item.stem.split("-")[-1]), RATE)
        hits = np.flatnonzero(np.abs(raw) > 0.016)
        assert hits.size > 800
        text, lang = speech.recognize(raw[max(0, hits[0]-2000):hits[-1]+4500])
        out[item.stem.split("-")[1]] = {"text": text, "lang": lang}
        print(item.name, lang, text, flush=True)
    (root / "decoded.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf8")
    if "--samples" in sys.argv:
        from voice_samples import measure_prompts
        samples = measure_prompts(speech)
        print("Local TTS / Opus / ASR keyword check, separate from browser turns:", samples["stats"], flush=True)
        (root / "samples.json").write_text(json.dumps(samples, ensure_ascii=False, indent=2), encoding="utf8")
else:
    prompts = {}
    for code, text in (("zh", "请问咖啡店在哪里？"),
                       ("ja", "すみません、コーヒーショップはどこですか？"),
                       ("ko", "안녕하세요. 커피숍이 어디에 있나요?")):
        prompt = speech.synthesize(text, code)
        file = root / (code + ".wav")
        sf.write(file, prompt, RATE)
        rendered, rate = sf.read(file, dtype="float32")
        assert rate == RATE
        heard, language = speech.recognize(rendered)
        item = {"reference": text, "lang": language, "heard": heard,
                "sha256": hashlib.sha256(file.read_bytes()).hexdigest(), "samples": len(rendered)}
        if code in ("ja", "ko"):
            repeated = speech.synthesize(text, code)
            item["seed"] = INTERPRETER_SEED
            item["speed"] = INTERPRETER_SPEED[code]
            item["repeatable"] = bool(np.array_equal(prompt, repeated))
        prompts[code] = item
        print("Input", code, language, heard, item.get("repeatable"), flush=True)
    (root / "inputs.json").write_text(json.dumps(prompts, ensure_ascii=False), encoding="utf8")
