"""Text-layer fallback for image-only PDF pages. Images never touch disk."""
import io
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image


class PageReader:
    def __init__(self, root: Path):
        import rapidocr
        paths = Path(rapidocr.__file__).resolve().parent / "models"
        files = {"Det": "PP-OCRv6_det_small.onnx", "Rec": "PP-OCRv6_rec_small.onnx",
                 "Cls": "ch_ppocr_mobile_v2.0_cls_mobile.onnx"}
        if not all((paths / f).is_file() for f in files.values()):
            raise ValueError("Missing offline PP-OCR weights")
        self.engine = rapidocr.RapidOCR(params={
            **{k + ".model_path": str(paths / v) for k, v in files.items()},
            "Global.log_level": "error",
            "Global.text_score": 0.55,
            "EngineConfig.onnxruntime.intra_op_num_threads": 3,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        })
        self.lock = Lock()

    def read(self, encoded: bytes):
        with Image.open(io.BytesIO(encoded), formats=("JPEG",)) as page:
            if page.width * page.height > 3300000 or max(page.size) > 1800:
                raise ValueError("Invalid page size")
            pixels = np.asarray(page.convert("L"))
        if pixels.std() < 1.0:
            return {"text": "", "uncertain": False}
        with self.lock:
            result = self.engine(pixels)
        text = []
        uncertain = False
        for line, score in zip(result.txts or [], result.scores or []):
            if score < 0.80:
                uncertain = True
                continue
            if line.strip():
                text.append(line.strip())
        return {"text": "\n".join(text), "uncertain": uncertain}
