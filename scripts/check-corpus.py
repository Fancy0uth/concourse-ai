"""Paired evaluation on the entire Google FLEURS cmn_hans_cn test split.

CC BY 4.0, FLEURS by Conneau et al. (2022). No training, speaker inference,
upload, transcription files or redistribution of recordings. The only network
operation is the separate --fetch command. Decode the official archives
directly in memory, never extract paths from tar.
"""
from collections import Counter
from hashlib import file_digest, sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sys
import tarfile
from tempfile import NamedTemporaryFile
import time
import unicodedata
from urllib import request, parse

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'media'))
from speech import Speech, RATE
from paired_asr import primary_provenance, segments, distance, raw
from voice_samples import opus_roundtrip

RUNTIME = Path(os.environ["LIVEX_RUNTIME"]).resolve()
DATA = Path(os.getenv("LIVEX_FLEURS", RUNTIME / "verification" / "fleurs")).resolve()
REVISION = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
SITE = "https://huggingface.co/datasets/google/fleurs"
ASSETS = {
    "test.tsv": (491487, "5734461648f816181d7dab5fc79204b18c4b9bc2cd5138225b25c72d18385d21"),
    "audio/test.tar.gz": (525346466, "09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166"),
}


class Redirects(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parts = parse.urlsplit(newurl)
        if (parts.scheme != "https" or parts.port not in (None, 443) or not parts.hostname or
                not (parts.hostname == 'huggingface.co' or parts.hostname.endswith(('.hf.co', '.huggingface.co')))):
            raise ValueError("Unexpected dataset redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def verify(path, size, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest() == digest


def prepare(fetch):
    if DATA.is_relative_to(ROOT):
        raise ValueError("Choose a benchmark directory outside the application")
    for suffix, (size, digest) in ASSETS.items():
        file = DATA / Path(suffix).name
        if verify(file, size, digest):
            continue
        if file.exists() or file.is_symlink():
            raise ValueError(f"Unverified file in the benchmark folder: {file.name}")
        if not fetch:
            raise FileNotFoundError("Use npm run setup:quality:corpus before the offline test")
        DATA.mkdir(parents=True, exist_ok=True)
        url = f"{SITE}/resolve/{REVISION}/data/cmn_hans_cn/{suffix}"
        print("Downloading", suffix, size)
        with NamedTemporaryFile(dir=DATA, delete=False) as tmp:
            temp = Path(tmp.name)
        try:
            with request.build_opener(Redirects).open(url, timeout=90) as source, temp.open("wb") as target:
                if source.status != 200:
                    raise ValueError("Could not load official split")
                count = 0
                for block in iter(lambda: source.read(512*1024), b""):
                    count += len(block)
                    if count > size:
                        raise ValueError("Exceeded declared size")
                    target.write(block)
            if not verify(temp, size, digest):
                raise ValueError("Dataset hash mismatch")
            temp.rename(file)
        finally:
            temp.unlink(missing_ok=True)
    print("Google FLEURS cmn_hans_cn test split verified · CC BY 4.0")


def clips():
    rows = {}
    for row in (DATA / 'test.tsv').read_text('utf8').splitlines():
        _, name, sentence, _, _, length, _ = row.split('\t')
        assert re.fullmatch(r'\d+\.wav', name) and name not in rows
        rows[name] = (sentence, int(length))
    assert len(rows) == 945
    with tarfile.open(DATA / 'test.tar.gz', 'r|gz') as archive:
        for member in archive:
            if member.isdir():
                continue
            assert member.isfile() and member.size < 3_000_000
            assert re.fullmatch(r'test/\d+\.wav', member.name)
            sentence, length = rows.pop(member.name[5:])
            with archive.extractfile(member) as audio:
                data, rate = sf.read(BytesIO(audio.read()), dtype="float32")
            assert rate == RATE and data.shape == (length,) and np.isfinite(data).all()
            yield member.name[5:-4], sentence, data
    assert not rows


def normalize(text):
    # Score the verbatim transcript, not the tokenized/split words. Retain
    # digit and script differences. This is not an official leaderboard CER.
    return raw(unicodedata.normalize("NFKC", text))


def by_reference(samples):
    """Give each distinct normalized reading prompt the same final weight."""
    groups = {}
    for row in samples:
        groups.setdefault(row["prompt"], []).append(row)
    assert len(groups) == 349
    assert Counter(map(len, groups.values())) == {1: 11, 2: 80, 3: 258}
    totals = {"primary": [], "visitor": []}
    improved = worse = 0
    for rows in groups.values():
        assert len({x["chars"] for x in rows}) == 1 and rows[0]["chars"] > 0
        for key in totals:
            totals[key].append(sum(row[key] for row in rows) / sum(row["chars"] for row in rows))
        improved += totals["visitor"][-1] < totals["primary"][-1]
        worse += totals["visitor"][-1] > totals["primary"][-1]
    return dict(n=len(groups), better=improved, worse=worse,
                **{key: round(sum(values)/len(values), 8) for key, values in totals.items()})


def compare(engine):
    started = time.perf_counter()
    samples = []
    methods = Counter()
    prompts = {}
    for index, (record, sentence, data) in enumerate(clips(), 1):
        audio = opus_roundtrip(data)
        cuts = segments(engine, audio)
        before, after = [], []
        digest = sha256()
        for clip in cuts:
            block = np.ascontiguousarray(clip, dtype=np.float32)
            digest.update(len(block).to_bytes(4, "little"))
            digest.update(block.tobytes())
            frame = sha256(block.tobytes()).digest()
            first, _ = engine.recognize(block)
            second, _, method = engine.recognize_visit(block)
            assert sha256(block.tobytes()).digest() == frame
            methods[method] += 1
            before.append(first)
            after.append(second)
        truth = normalize(sentence)
        prompt = prompts.setdefault(truth, len(prompts))
        a, b = normalize("".join(before)), normalize("".join(after))
        samples.append(dict(record=record, prompt=prompt, samples=len(data), pieces=len(cuts), pairedSha256=digest.hexdigest(),
                            chars=len(truth), primary=distance(a, truth), visitor=distance(b, truth),
                            changed=a != b))
        if index % 75 == 0:
            print('FLEURS', index, 'of 945', round(time.perf_counter()-started, 1), 's', flush=True)
    assert len(samples) == 945
    chars = sum(x["chars"] for x in samples)

    def counts(key):
        errors = sum(x[key] for x in samples)
        return dict(exact=sum(x[key] == 0 for x in samples), errors=errors, cer=round(errors/chars, 6))

    summary = dict(n=len(samples), byReference=by_reference(samples), seconds=round(sum(x["samples"] for x in samples)/RATE, 2),
                   clips=sum(x["pieces"] for x in samples), empty=sum(not x["pieces"] for x in samples),
                   chars=chars, primary=counts("primary"), visitor=counts("visitor"),
                   changed=sum(x["changed"] for x in samples), better=sum(x["primary"]>x["visitor"] for x in samples),
                   worse=sum(x["primary"]<x["visitor"] for x in samples), methods=methods)
    return dict(summary=summary, primarySource=primary_provenance(), reviewers=["X-ASR", "Paraformer"], dataset="Google FLEURS (Conneau et al., 2022) cmn_hans_cn test",
                source=SITE, revision=REVISION, license="https://creativecommons.org/licenses/by/4.0/",
                preparation="aiortc Opus, Silero VAD and live onset logic, same PCM per pair. "
                "Concatenate decoded segments per original file. Score TSV raw text (NFKC, uppercase, "
                "drop punctuation and spaces). No denoising, diarization, customer recordings or reference bias.",
                files=ASSETS, rows=samples)


if __name__ == "__main__":
    if sys.argv[1:] == ["--fetch"]:
        prepare(True)
    elif not sys.argv[1:]:
        prepare(False)
        report = Path(os.getenv("LIVEX_EVIDENCE", DATA)).resolve()
        if report.is_relative_to(ROOT):
            raise ValueError("Keep evidence outside the app")
        recognizer = Speech.__new__(Speech)
        recognizer.root = RUNTIME / "models"
        recognizer.load_recognizers(recognizer.root)
        assert recognizer.context and recognizer.reviewer, "Install the visitor recognizer for this comparison"
        results = compare(recognizer)
        report.mkdir(parents=True, exist_ok=True)
        (report / 'asr-public.json').write_text(json.dumps(results, indent=2)+'\n', 'utf8')
        totals = results["summary"]
        print("FLEURS result", json.dumps(totals))
        assert totals["visitor"]["errors"] <= totals["primary"]["errors"], "Review paired public regressions"
    else:
        raise SystemExit("Supported arguments: --fetch or none")
