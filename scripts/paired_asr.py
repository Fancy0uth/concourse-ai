"""Common scoring and Silero segmentation for controlled and public recordings."""
import re
import unicodedata

import numpy as np

from speech import SpeechWindow

DGT = str.maketrans("零〇一二三四五六七八九", "00123456789")
NUM = re.compile(r"[零〇一二三四五六七八九十百0-9]+(?=号?登机[口门])")


def primary_provenance():
    """Hash the actual common functions. The frozen v2.4 primary paths
    were checked against the old source, not the candidates' scores.
    Keep future unpinned comparison runs possible but label them clearly.
    """
    import ast
    from hashlib import sha256
    from pathlib import Path
    import speech

    published = {
        "Onset": "0912e39b488d2cdc9a300b9eff2ae87dfa58c5045a7a2a28f12e5ba0ed9f9cf9",
        "recognize": "af10df626de2a3b245493bdd53a0f92254ee526cd82477cca435ca10d7ec2e72",
        "detector": "c80f3b11e85b9aeb4fe399a45a3c7e18807627ed86bce9c6a3ef280ff901e660",
        "detect_language": "8425ded4e42653abb548a4a9997917032ed99cfd5cfed734e99f8ce05054cb00",
        "refine_english": "b79409a45e5add2b95a7839d7abfcc51f6afadca74b5572310f2459086aebe48",
    }
    text = Path(speech.__file__).read_text("utf8")
    actual = {node.name: sha256(ast.get_source_segment(text, node).encode()).hexdigest()
              for node in ast.walk(ast.parse(text)) if isinstance(node, (ast.ClassDef, ast.FunctionDef))
              and node.name in published}
    return {"matchesV24": published == actual, "functions": actual}


def numeric(m):
    s = m[0].translate(DGT)
    if "百" in s:
        hundreds, _, tail = s.partition("百")
        if not re.fullmatch("[1-9]", hundreds):
            return s
        if re.fullmatch("0[1-9]", tail):
            return hundreds + tail
        if not re.fullmatch("[1-9]十[1-9]?", tail):
            return s
        s = tail
    else:
        hundreds = ""
    tens = re.fullmatch("([1-9]?)十([1-9]?)", s)
    return hundreds + (tens[1] or "1") + (tens[2] or "0") if tens else s


def raw(text):
    return "".join(c.upper() for c in text if not c.isspace() and unicodedata.category(c)[0] != "P")


def norm(text):
    return NUM.sub(numeric, raw(text))


def distance(a, b):
    prev = list(range(len(a)+1))
    for i, y in enumerate(b):
        row = [i+1]
        for j, x in enumerate(a):
            row.append(min(row[-1]+1, prev[j+1]+1, prev[j]+(x != y)))
        prev = row
    return prev[-1]


def segments(engine, x, pad_ms=0):
    """Feed the production microphone loop, including its silent tail guard."""
    signal = np.pad(x, (16*pad_ms, 20000))
    window = SpeechWindow(engine.detector())
    parts = []
    for i in range(0, len(signal)-511, 512):
        window.feed(signal[i:i+512])
        segment = window.take()
        if segment is not None and segment[0].size > 2400:
            parts.append(segment[0])
    return parts
