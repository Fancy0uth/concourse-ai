"""Prepare the optional speech and translation models outside the application."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from setup import LOCK, RUNTIME, obtain, prepare, sha


def unpack_source(archive, destination):
    with zipfile.ZipFile(archive) as package:
        for item in package.infolist():
            name = item.filename.partition("/")[2]
            if item.is_dir() or not (
                name in ("LICENSE", "convert_hf_to_gguf.py")
                or name.startswith(("gguf-py/gguf/", "conversion/"))
            ):
                continue
            file = (destination / name).resolve()
            if not file.is_relative_to(destination) or item.file_size > 30_000_000:
                raise ValueError("Unexpected converter path or file size")
            file.parent.mkdir(exist_ok=True, parents=True)
            with file.open("xb") as target:
                target.write(package.read(item))


def verified(file, spec):
    return file.is_file() and file.stat().st_size == spec["bytes"] and sha(file) == spec["sha256"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--source", type=Path)
    parser.add_argument("--hy", action="store_true")
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    spec = LOCK["interpreter"]
    for model in LOCK["models"]:
        if model.get("optional") == "interpret":
            prepare(model, args.verify)
    if args.hy:
        if args.source or args.download:
            raise ValueError("Use --hy separately from --source and --download")
        fast = LOCK["fastInterpreter"]
        target = RUNTIME / fast["file"]
        obtain(target.parent, fast["license"], args.verify)
        obtain(target.parent, {**fast, "path": target.name}, args.verify)
        print("Hy-MT2-1.8B and Supertonic 3 verified")
        return
    out = RUNTIME / spec["file"]
    if verified(out, spec):
        print("Qwen3.5-4B and Supertonic 3 verified")
        return
    if args.verify or out.exists():
        raise ValueError("Missing or incompatible Q8 model at " + str(out))
    if args.source and args.download:
        raise ValueError("Specify either --source or --download")
    if not args.source and not args.download:
        raise ValueError("Pass --source <Qwen3.5-4B directory> or --download to fetch the 9.3 GB source")
    cache = RUNTIME / "interpreter-build"
    cache.mkdir(parents=True, exist_ok=True)
    source = args.source.resolve() if args.source else cache / "Qwen3.5-4B"
    if source.name != "Qwen3.5-4B":
        raise ValueError("Use the original model directory name Qwen3.5-4B for deterministic GGUF metadata")
    for file, expected in spec["weights"].items():
        if args.download:
            obtain(source, {"url": spec["source"].replace("/tree/", "/resolve/") + "/" + file,
                            "path": file, "sha256": expected, "bytes": spec["sizes"][file]}, False)
        elif not (source / file).is_file() or sha(source / file) != expected:
            raise ValueError("Unexpected input: " + file)
    if any(f.suffix.lower() in {".py", ".bin", ".pyc", ".pkl", ".pt", ".pth"} or
           (f.suffix in {".safetensors", ".json", ".jinja"} and f.name not in spec["weights"])
           for f in source.iterdir()):
        raise ValueError("Use a clean model directory with the published safetensors only")
    archive = obtain(cache, spec["converter"], False)
    env = {**os.environ, "HF_HOME": str(cache / "huggingface"), "HF_HUB_OFFLINE": "1",
           "TRANSFORMERS_OFFLINE": "1", "OMP_NUM_THREADS": "4", "PYTHONDONTWRITEBYTECODE": "1"}
    for key in ("NO_LOCAL_GGUF", "PYTHONPATH", "PYTHONHOME"):
        env.pop(key, None)
    with tempfile.TemporaryDirectory(dir=cache) as work:
        folder = Path(work).resolve()
        unpack_source(archive, folder)
        temp = folder / out.name
        subprocess.run([sys.executable, "-u", str(folder / "convert_hf_to_gguf.py"), str(source),
                        "--outtype", "q8_0", "--outfile", str(temp)], cwd=folder, env=env, check=True)
        if not verified(temp, spec):
            raise ValueError("Conversion differs from locked model. Existing model was not changed.")
        out.parent.mkdir(exist_ok=True, parents=True)
        temp.rename(out)
    print("Prepared", out.name)


if __name__ == "__main__":
    main()
