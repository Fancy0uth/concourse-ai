from pathlib import Path
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
import torch
import ctranslate2


def prepare(root):
    torch.set_num_threads(4)
    for source in ("en-zh", "zh-en"):
        folder = root / f"opus-mt-{source}"
        target = folder / "ct2"
        if (target / "model.bin").is_file():
            continue
        converter = ctranslate2.converters.TransformersConverter(str(folder), low_cpu_mem_usage=False)
        folder_tmp = folder / "ct2.converting"
        converter.convert(str(folder_tmp), quantization="int8", force=True)
        ctranslate2.Translator(str(folder_tmp), device="cpu", compute_type="int8")
        folder_tmp.rename(target)
        print("Converted", source, flush=True)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve())
