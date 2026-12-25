"""Compare the same waveform through the unchanged primary and the visitor path.

This is a synthetic engineering regression, not an estimate of real-world
accuracy. No user audio or browser transcripts are accepted. References are
available only to this scorer. The optional legacy replay uses exact WAV hashes.
"""
from collections import Counter
from hashlib import sha256
import json
import math
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import time

import numpy as np
import soundfile as sf

from recognition_cases import CASES, GATES, GATE_SPEAKERS, SPELL, RETRY, render, noisy, voice_pack, RATE
from voice_samples import opus_roundtrip
from speech import Speech
from paired_asr import primary_provenance, norm, raw, distance, segments

# Pinned before the legacy synthesizer changed the pronunciation of 借还柜.
LEGACY = {
    "gate": ("B十二登机口怎么走？",
             "e585c0fc74328b5d3d47eb677863161f2be866e03e22650d9097eb71f1983c6c",
             "06e24d4a7d1f13c55deea1c427566add3191457e9cd6cc06039a12e93b6fbd1e"),
    "lounge": ("我想去贵宾休息室。",
               "1d75eea72b9c46037f8580f60727d9e2c6b360d062a0ae1884aed063e6fd27ef",
               "93582aa2e33b87d34734f42b7bec67968154adae4f1a44b97708b97a3a895270"),
    "manual": ("雨伞借还柜的解锁口令是什么？",
               "8eb158113e190862d8a0de256ca9bff2775a8c25234e683052333c198262d162",
               "c1e3ec5d0f88a730cee6abb20842cc1f6e71cd5cfd41683d2674601750e205cc"),
}
ROOT = Path(__file__).resolve().parents[1]
def read_clip(file, sha):
    assert not file.is_symlink() and sha256(file.read_bytes()).hexdigest() == sha, file.name
    data, sr = sf.read(file, dtype="float32")
    assert sr == RATE and data.ndim == 1 and RATE//2 < len(data) < RATE*12 and np.isfinite(data).all()
    return data


def corpus(folder, speakers=voice_pack.PAIRS, cases=CASES):
    expected = {f"{voice}-{group}-{i:02}": (voice, group, line)
                for voice in speakers for group, lines in cases.items()
                for i, line in enumerate(lines)}
    rows = json.loads((folder / "manifest.json").read_text("utf-8"))
    assert len(rows) == len(expected)
    for row in rows:
        key = row["key"]
        who, group, reference = expected.pop(key)
        assert (who, group, reference) == (row["speaker"], row["group"], row["reference"])
        data = read_clip(folder / (key+".wav"), row["sha256"])
        assert len(data) == row["samples"]
        for noise in (False, True):
            clip = opus_roundtrip(noisy(data, key) if noise else data)
            yield dict(key=key, speaker=who, group=group, reference=reference,
                       condition="20dB" if noise else "clean", wavSha256=row["sha256"], samples=len(data)), clip


def legacy(folder, engine):
    # Phase shifts exercise segmentation at different 512-sample boundaries.
    # They are repeated measurements of six clips, not additional speakers.
    for key, (reference, clean, noisy_sha) in LEGACY.items():
        for noise, digest in enumerate((clean, noisy_sha)):
            name = key + ("-noise" if noise else "")
            x = opus_roundtrip(read_clip(folder / (name + ".wav"), digest))
            for pad_ms in (0, 16, 41, 65, 96, 104, 144, 176, 203, 231, 255, 278, 326, 350, 391, 415):
                parts = segments(engine, x, pad_ms)
                assert len(parts) == 1, (name, pad_ms, len(parts))
                yield dict(key=name, speaker="legacy", group=key, reference=reference,
                           condition="20dB" if noise else "clean", wavSha256=digest, padMs=pad_ms), parts[0]


def score(engine, cases):
    rows = []
    for row, data in cases:
        data = np.ascontiguousarray(data, dtype=np.float32)
        before = sha256(data.tobytes()).hexdigest()
        start = time.perf_counter()
        baseline, _ = engine.recognize(data)
        then = time.perf_counter()
        result, _, source = engine.recognize_visit(data)
        end = time.perf_counter()
        assert before == sha256(data.tobytes()).hexdigest()
        rows.append(dict(**row, primary=baseline, visitor=result, method=source, pcmSha256=before,
                         primaryMs=round(1000*(then-start), 1), visitorMs=round(1000*(end-then), 1)))
        if len(rows) % 36 == 0:
            print("Pairs:", len(rows), flush=True)
    return rows


def summary(rows):
    def counts(which):
        edits = sum(distance(norm(r["reference"]), norm(r[which])) for r in rows)
        chars = sum(len(norm(r["reference"])) for r in rows)
        return dict(exact=sum(raw(r["reference"]) == raw(r[which]) for r in rows),
                    equivalent=sum(norm(r["reference"]) == norm(r[which]) for r in rows),
                    edits=edits, characters=chars, cer=round(edits/chars, 5),
                    p95Ms=sorted(r[which+"Ms"] for r in rows)[math.ceil(.95*len(rows))-1])
    return dict(n=len(rows), primary=counts("primary"), visitor=counts("visitor"),
                changed=sum(r["primary"] != r["visitor"] for r in rows),
                regressions=sum(norm(r["primary"]) == norm(r["reference"]) != norm(r["visitor"]) for r in rows),
                worseEdits=sum(distance(norm(r["reference"]), norm(r["primary"])) <
                               distance(norm(r["reference"]), norm(r["visitor"])) for r in rows),
                methods=Counter(r["method"] for r in rows))


def breakdown(rows, keys):
    return {"all": summary(rows), **{label: summary([r for r in rows if r[key] == label])
            for key in keys for label in sorted({r[key] for r in rows})}}


def main():
    assert norm("一百一十二号登机口") == "112号登机口"
    assert norm("B一二三登机口") == "B123登机口" != norm("B一十二登机口") == "B12登机口"
    models = Path(os.environ["LIVEX_RUNTIME"]) / "models"
    output = Path(os.environ["LIVEX_EVIDENCE"]).resolve() if os.getenv("LIVEX_EVIDENCE") else None
    if output:
        assert not output.is_relative_to(ROOT)
        output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="livex-asr-") as tmp:
        if os.getenv("LIVEX_ASR_FIXTURES"):
            folder = Path(os.environ["LIVEX_ASR_FIXTURES"]).resolve()
            assert not folder.is_relative_to(ROOT)
        else:
            folder = Path(tmp)
            render(models, folder)
        engine = Speech.__new__(Speech)
        engine.root = models
        engine.load_recognizers(models)
        assert engine.context and engine.reviewer, "Run npm run setup:live:asr first"
        engine.recognize_visit(np.zeros(RATE, dtype=np.float32))
        rows = score(engine, corpus(folder))
        groups = breakdown(rows, ("group", "condition", "speaker"))
        print(json.dumps(groups["all"], ensure_ascii=False))
        report = dict(synthetic=True, primarySource=primary_provenance(), sampleRate=RATE, codec="aiortc Opus",
                      noise="seeded white noise at +20dB SNR before Opus",
                      baseline="SenseVoice ITN, same PCM as visitor", summary=groups, rows=rows)
        if os.getenv("LIVEX_TEST_VOICE"):
            fixed = list(legacy(Path(os.environ["LIVEX_TEST_VOICE"]), engine))
            repeat = score(engine, fixed)
            report["legacy"] = dict(summary=breakdown(repeat, ("group", "condition", "key")), rows=repeat)
            print("Legacy:", json.dumps(report["legacy"]["summary"]["all"], ensure_ascii=False))
        if output:
            (output / "asr-benchmark.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), "utf-8")
        all_cases = groups["all"]
        assert not all_cases["regressions"] and not all_cases["worseEdits"], "Review recognition regressions"
        assert not groups["controls"]["changed"], "Control changed"
        assert all_cases["visitor"]["equivalent"] > all_cases["primary"]["equivalent"]
        if "legacy" in report:
            old = report["legacy"]["summary"]
            assert old["all"]["worseEdits"] == 0
            for name in ("manual", "gate"):
                assert old[name]["visitor"]["equivalent"] > old[name]["primary"]["equivalent"], name
        print("Verified paired recognition, controls, code boundaries and synthetic coverage")




def gate_test():
    """No exact gate list is ever exposed to the recognizers."""
    import subprocess
    models = Path(os.environ["LIVEX_RUNTIME"]) / "models"
    output = Path(os.getenv("LIVEX_EVIDENCE", models.parent / "quality-probe")).resolve()
    assert not output.is_relative_to(ROOT)
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="livex-gates-") as tmp:
        folder = Path(os.getenv("LIVEX_GATE_FIXTURES", tmp)).resolve()
        assert not folder.is_relative_to(ROOT)
        # Keep generated clips only on an explicit external destination.
        # Refuse to replace existing recordings or an incomplete manifest.
        if not folder.exists() or not any(folder.iterdir()):
            render(models, folder, GATE_SPEAKERS, GATES)
        # Separate corpus only for multi-turn WebRTC tests. Do not alter
        # the original 192 observations or use the answers as ASR context.
        extra = folder / "spelling-v1"
        assert extra.resolve() == extra and not extra.is_symlink()
        if not extra.exists() or not any(extra.iterdir()):
            render(models, extra, GATE_SPEAKERS, SPELL)
        spelling = [row for row, _ in corpus(extra, GATE_SPEAKERS, SPELL) if row["condition"] == "clean"]
        assert len(spelling) == 18
        retry_dir = folder / "retry-v1"
        assert retry_dir.resolve() == retry_dir and not retry_dir.is_symlink()
        if not retry_dir.exists() or not any(retry_dir.iterdir()):
            render(models, retry_dir, GATE_SPEAKERS, RETRY)
        retries = [row for row, _ in corpus(retry_dir, GATE_SPEAKERS, RETRY) if row["condition"] == "clean"]
        assert len(retries) == 30
        engine = Speech.__new__(Speech)
        engine.root = models
        engine.load_recognizers(models)
        assert engine.context and engine.reviewer, "Install the visitor recognizer before the paired test"
        rows = score(engine, corpus(folder, GATE_SPEAKERS, GATES))
        assert len(rows) == 192
        groups = breakdown(rows, ("group", "condition", "speaker"))
        # Pass only synthetic transcripts to the same T2 resolver. Both
        # sides use the current refusal/confirmation rules to isolate ASR.
        judged = subprocess.run(
            [os.getenv("LIVEX_NODE", "node"), "scripts/check-directions.mjs", "--transcripts"],
            cwd=ROOT, input=json.dumps(rows), capture_output=True, check=True, text=True, encoding="utf-8")
        routes = json.loads(judged.stdout)
        report = dict(synthetic=True, primarySource=primary_provenance(), speakers=[k[0] for k in GATE_SPEAKERS.values()],
                      input="16 fixed prompts with 6 other Kokoro speakers, clean and 20 dB plus Opus",
                      summary=groups, routes=routes, rows=rows, spelling=spelling, retries=retries)
        (output / "asr-gates.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), "utf8")
        print("Gate recognition:", json.dumps(groups["all"]))
        print("Routing:", json.dumps(routes))
        assert routes["visitor"]["unexpected"] <= routes["primary"]["unexpected"], "Unexpected extra direct route"
        assert routes["visitor"]["refusals"] == groups["refusal"]["n"]
        assert not routes["visitor"]["unexpected"]
        assert groups["all"]["regressions"] == 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--gates"]:
        gate_test()
    else:
        main()
