"""Fetch, check, and prepare only the pinned assets required for local inference."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import time
import zipfile

import requests

HERE = Path(__file__).resolve().parent
LOCK = json.loads((HERE / "models.lock.json").read_text(encoding="utf-8"))
RUNTIME = Path(os.environ["LIVEX_RUNTIME"]).resolve()
MODELS = RUNTIME / "models"


def sha(path):
    if path.is_dir():
        manifest = "".join(p.name + ":" + sha(p) + "\n" for p in sorted(path.glob("*.jpg")))
        return sha256(manifest.encode()).hexdigest()
    with path.open("rb") as data:
        return file_digest(data, "sha256").hexdigest()


def obtain(root, item, verify):
    target = (root / item["path"]).resolve()
    if not target.is_relative_to(root) or not item["url"].startswith("https://"):
        raise ValueError("Invalid asset path or URL")

    def valid(file):
        return (file.is_file() and file.stat().st_size == item["bytes"]
                and sha(file) == item["sha256"])

    if not valid(target):
        if verify:
            raise ValueError(f"Missing or corrupt asset: {target}")
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(target.name + ".partial")
        for attempt in range(4):
            try:
                print("Downloading", item["path"], flush=True)
                with requests.get(item["url"], stream=True, timeout=(18, 150)) as response:
                    response.raise_for_status()
                    size = 0
                    with temp.open("wb") as out:
                        for data in response.iter_content(1024 * 1024):
                            size += len(data)
                            if size > item["bytes"]:
                                raise ValueError("Unexpected size")
                            out.write(data)
                if not valid(temp):
                    raise ValueError("Unexpected checksum")
                temp.replace(target)
                break
            except (OSError, ValueError, requests.RequestException) as exc:
                if attempt == 3:
                    raise RuntimeError(f"Cannot obtain {item['path']} ({type(exc).__name__})") from None
                time.sleep(1 + 2 * attempt)
    return target


def repository(verify):
    shared = Path.home() / ".x-repo/github.com/HumanAIGC/lite-avatar"
    local = RUNTIME / "lite-avatar"
    default = local if local.exists() or not shared.exists() else shared
    repo = Path(os.environ.get("LIVEX_LITE_REPO", default)).resolve()
    if not repo.exists() and not verify and repo == local:
        subprocess.run(["git", "clone", "--no-checkout", LOCK["repo"], str(repo)], check=True)
        subprocess.run(["git", "-C", str(repo), "checkout", "--detach", LOCK["commit"]], check=True)
    head = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
    if head != LOCK["commit"]:
        raise RuntimeError("Set LIVEX_LITE_REPO to a checkout of " + LOCK["commit"])
    sample = repo / "data/sample_data.zip"
    if sha(sample) != LOCK["sampleSha256"]:
        raise RuntimeError("Unexpected sample_data.zip")
    return sample


def check_unpacked(name, paths, verify, unpack):
    files = LOCK["extracted"][name]

    def valid():
        return all((paths / rel).exists() and sha(paths / rel) == expected for rel, expected in files.items())

    if not valid() and not verify:
        unpack()
    if not valid():
        raise ValueError("Missing or corrupt files in " + name)


def prepare(item, verify):
    asset = obtain(MODELS, item, verify)
    if asset.name.endswith(".tar.bz2"):
        name = asset.name.removesuffix(".tar.bz2")

        def unpack():
            with tarfile.open(asset) as tar:
                for entry in tar:
                    if (not (entry.isdir() or entry.isfile())
                            or not (MODELS / entry.name).resolve().is_relative_to(MODELS / name)):
                        raise ValueError("Unexpected archive entry")
                tar.extractall(MODELS, filter="data")

        check_unpacked(name, MODELS / name, verify, unpack)
    print("OK", item["path"], flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--cuda", action="store_true")
    parser.add_argument("--with-interpret", action="store_true")
    parser.add_argument("--with-lite", action="store_true")
    parser.add_argument("--only-context", action="store_true")
    parser.add_argument("--only-layers", action="store_true")
    args = parser.parse_args()
    if sys.version_info[:2] != (3, 11) or sys.version_info.micro < 9:
        raise RuntimeError("Use CPython 3.11.9 or newer within the 3.11 series")
    wanted = [m for m in LOCK["models"] if args.with_lite or m["path"] not in ("model.pb", "model_1.onnx")]
    if args.only_context or args.only_layers:
        feature = "layers" if args.only_layers else "context"
        for model in wanted:
            if model.get("optional") == feature:
                prepare(model, args.verify)
        return
    wanted = [m for m in wanted if m.get("optional") != "layers" or (MODELS / m["path"]).exists()]
    wanted = [m for m in wanted if m.get("optional") != "context"
              or (MODELS / m["path"].split("/")[0].removesuffix(".tar.bz2")).is_dir()]
    if not args.with_interpret:
        wanted = [m for m in wanted if m.get("optional") != "interpret" or
                  (MODELS / m["path"].removesuffix(".tar.bz2")).is_dir()]
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda item: prepare(item, args.verify), wanted))
    if args.with_lite:
        sample = repository(args.verify)
        target = MODELS / "avatar"

        def unpack_sample():
            with zipfile.ZipFile(sample) as archive:
                if not all((target / item).resolve().is_relative_to(target / "preload")
                           for item in archive.namelist()):
                    raise ValueError("Unexpected sample asset")
                archive.extractall(target)

        check_unpacked("avatar", target, args.verify, unpack_sample)
        print("OK LiteAvatar reference files and checkout")
    if args.cuda:
        wheel = obtain(RUNTIME, LOCK["cudaWheel"], args.verify)
        target = RUNTIME / "sherpa-cu"

        def install():
            subprocess.run(["uv", "pip", "install", "--target", str(target), "--python", sys.executable,
                            "--no-index", "--no-deps", "--reinstall", str(wheel)], check=True)

        check_unpacked("sherpa-cu", target, args.verify, install)
        print("OK CUDA speech wheel")
    if not args.verify:
        from prepare_translation import prepare as convert
        convert(MODELS)
    for pair in ("en-zh", "zh-en"):
        folder = MODELS / f"opus-mt-{pair}/ct2"
        for name in ("model.bin", "config.json", "shared_vocabulary.json"):
            file = folder / name
            if not file.exists() or not file.stat().st_size:
                raise ValueError(f"Missing {file}")
    from language import Translation
    Translation(MODELS)
    import rapidocr
    check_unpacked("rapidocr", Path(rapidocr.__file__).parent / "models", True, None)
    print("OK RapidOCR detector, classifier and recognizer")
    print(f"Verified {len(wanted)} model files, archive contents and both translation directions.")


if __name__ == "__main__":
    main()
