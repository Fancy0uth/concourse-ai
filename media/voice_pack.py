"""Verified bilingual voice pairs. No speaker cloning or visitor audio input."""
import base64
from hashlib import file_digest, sha256
import io
import json
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import wave

SPEC = json.loads(Path(__file__).with_name("models.lock.json").read_text("utf-8"))["voicePack"]
NAME = SPEC["path"].removesuffix(".tar.bz2")
# IDs in the publisher's zh v1.1 speaker table, not user-selectable numeric input.
PAIRS = {"mist": (3, 0), "reed": (71, 1), "amber": (19, 2)}
SAMPLES = {"zh": "您好，我是您的购物助手。",
           "en": "How can I help you today?"}


def verify_tree(folder: Path):
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError("Missing speech pack")
    files = {}
    for path in folder.rglob("*"):
        if path.is_symlink() or not path.resolve().is_relative_to(folder.resolve()):
            raise ValueError("Invalid speech pack entry")
        if path.is_file():
            with path.open("rb") as file:
                files[path.relative_to(folder).as_posix()] = file_digest(file, "sha256").hexdigest()
    manifest = json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    if sha256(manifest.encode()).hexdigest() != SPEC["tree"]:
        raise ValueError("Unexpected speech pack contents")


def prepare(verify):
    from setup import MODELS, obtain
    folder = MODELS / NAME
    archive = obtain(MODELS, SPEC, verify)
    if not verify and not folder.exists():
        with TemporaryDirectory(dir=MODELS) as directory, tarfile.open(archive) as package:
            base = Path(directory).resolve()
            for entry in package:
                if (not (entry.isdir() or entry.isfile()) or entry.size > 420_000_000 or
                        not (base / entry.name).resolve().is_relative_to(base / NAME)):
                    raise ValueError("Invalid speech archive entry")
            package.extractall(base, filter="data")
            verify_tree(base / NAME)
            (base / NAME).rename(folder)
    verify_tree(folder)
    print("Kokoro zh v1.1 archive and voices verified")


def load(root, so, device):
    folder = root / NAME
    verify_tree(folder)

    def file(name):
        return str(folder / name)

    spec = so.OfflineTtsKokoroModelConfig(
        model=file(SPEC["model"]), voices=file("voices.bin"), tokens=file("tokens.txt"),
        lexicon=",".join(file("lexicon-" + lang + ".txt") for lang in ("zh", "us-en")),
    )
    config = so.OfflineTtsConfig(
        model=so.OfflineTtsModelConfig(kokoro=spec, provider=device, num_threads=3),
        rule_fsts=",".join(file(name + "-zh.fst") for name in ("phone", "date", "number")),
        max_num_sentences=1,
    )
    if not config.validate():
        raise ValueError("Invalid Kokoro model")
    model = so.OfflineTts(config)
    if model.num_speakers != 103:
        raise ValueError("Unexpected voice table")
    return model


def wav_base64(samples, rate):
    output = io.BytesIO()
    with wave.open(output, "wb") as file:
        file.setparams((1, 2, rate, 0, "NONE", "NONE"))
        file.writeframes((samples * 32767).astype("<i2").tobytes())
    return base64.b64encode(output.getvalue()).decode("ascii")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true")
    prepare(parser.parse_args().verify)
