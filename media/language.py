"""Offline retrieval and Chinese/English translation. Never fetch at inference time."""
import base64
from pathlib import Path
import re
from threading import Lock

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

from speech import detect_language


class Embeddings:
    name = "bge-small-zh-v1.5-int8-512-v1"

    def __init__(self, root: Path):
        folder = root / "bge-small-zh-v1.5"
        self.tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self.tokenizer.enable_padding()
        self.tokenizer.enable_truncation(max_length=512)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 3
        opts.inter_op_num_threads = 1
        self.model = ort.InferenceSession(str(folder / "onnx/model_quantized.onnx"), opts,
                                          providers=["CPUExecutionProvider"])
        self.lock = Lock()

    def encode(self, texts: list[str], query: bool):
        result = []
        if query:
            texts = ["为这个句子生成表示以用于检索相关文章：" + text for text in texts]
        with self.lock:
            for i in range(0, len(texts), 8):
                batch = self.tokenizer.encode_batch(texts[i:i + 8])
                values = {
                    "input_ids": np.array([t.ids for t in batch], np.int64),
                    "attention_mask": np.array([t.attention_mask for t in batch], np.int64),
                    "token_type_ids": np.array([t.type_ids for t in batch], np.int64),
                }
                vectors = self.model.run(["last_hidden_state"], values)[0][:, 0]
                # Each vector uses its own scale. Cosine scoring cancels the scale.
                for vector in vectors:
                    q = np.rint(vector * (127 / max(1e-8, np.max(np.abs(vector))))).astype("int8")
                    result.append(base64.b64encode(q.tobytes()).decode("ascii"))
        return {"model": self.name, "vectors": result}


class Translation:
    """MarianMT local models converted to int8 with CTranslate2."""

    def __init__(self, root: Path):
        import sentencepiece as spm
        import ctranslate2
        self.models = {}
        self.lock = Lock()
        for source, target in (("en", "zh"), ("zh", "en")):
            model = root / f"opus-mt-{source}-{target}"
            path = model / "ct2"
            # Interpreting is one short utterance at a time. A single worker
            # avoids barrier stalls while the media pool is rendering and
            # keeps the existing int8 CPU decoding and beam search intact.
            self.models[source] = (
                ctranslate2.Translator(str(path), device="cpu", compute_type="int8", intra_threads=1),
                spm.SentencePieceProcessor(model_file=str(model / "source.spm")),
                spm.SentencePieceProcessor(model_file=str(model / "target.spm")),
                target,
            )

    def translate(self, text: str, source: str):
        if source == "auto":
            source = detect_language(text)
        if source not in self.models:
            raise ValueError("Unsupported language")
        if source == "en" and text.isupper():
            # SenseVoice emits unpunctuated, capitalized English. MarianMT
            # distinguishes ordinary sentences from headings and acronyms.
            text = re.sub(r"\b[A-Z]+\b", lambda m: m[0] if m[0] in
                          {"I", "VIP", "TSA", "USD", "CNY", "ID", "PUMA", "QR", "WiFi", "USB"} else m[0].lower(), text)
            text = text[:1].upper() + text[1:]
            if re.match(r"^(How|What|When|Which|Where|Why|Can|Is|Do|Are|Could|Would)\b", text) and text[-1:].isalpha():
                text += "?"
        model, encoder, decoder, target = self.models[source]
        tokens = encoder.encode(text, out_type=str) + ["</s>"]
        with self.lock:
            result = model.translate_batch([tokens], beam_size=3, max_decoding_length=180,
                                           repetition_penalty=1.08)[0]
        out = decoder.decode(result.hypotheses[0]).strip()
        if not out:
            raise ValueError("Empty translation")
        return {"source": source, "target": target, "text": out, "model": f"opus-mt-{source}-{target}"}


if __name__ == "__main__":
    models = Path("models")
    embed = Embeddings(models)
    print("embedding bytes", len(base64.b64decode(embed.encode(["店内库存"], True)["vectors"][0])))
    tr = Translation(models)
    for line in ["请问咖啡店在哪里？", "Where is the nearest coffee shop?", "我想买一副眼镜。", "How much is this jacket?"]:
        print(line, tr.translate(line, "auto"))
