"""Independent reproducible visitor utterances, never recordings of real customers.

Keep the old single-voice set separate. All three speakers render every group.
Labels are references for evaluation, never sent to a recognizer or to the app.
"""
from pathlib import Path
import sys
from hashlib import sha256

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "media"))
import sherpa_onnx as so
import voice_pack
from speech import resample, RATE

# Domain nouns in new contexts, including sentences with no target noun.
CASES = {
    "terms": (
        "附近有贵宾休息室吗？",
        "找一下雨伞借还柜的位置。",
        "去值机柜台走哪边？",
        "我在航站楼里找问询处。",
        "最近的无障碍电梯在哪里？",
        "安检口今天排队吗？",
        "登机牌丢了可以补办吗？",
        "从咖啡店到医疗站要多久？",
    ),
    "codes": (
        "带我去B十二登机口。",
        "B十二号登机口在哪边？",
        "去A十二登机口怎么走？",
        "C三十六登机口在几楼？",
        "我要去一百一十二号登机口。",
        "请问B一二三号登机口在哪里？",
        "十二号登机口怎么走？",
        "我说的是B二十一登机口。",
    ),
    "controls": (
        "这把雨伞真的很贵。",
        "我要借一把雨伞。",
        "请问这件衣服贵不贵？",
        "我想把行李放到柜子里。",
        "咖啡已经凉了。",
        "我想去卫生间。",
        "不用预约，也不要给我发短信。",
        "我不同意退款。",
        "今天不买跑鞋了。",
        "再给我看看别的颜色。",
        "不需要帮我导航。",
        "不要使用我的相机。",
    ),
    "additional": (
        "麻烦告诉我行李提取处怎么走。",
        "我和朋友约在服务台见面。",
        "附近有没有可以充电的地方？",
        "这款运动外套还有其他颜色吗？",
        "能不能推荐一件冬天穿的衣服？",
        "我在等开往市中心的列车。",
        "请帮我查询航班信息。",
        "哪里可以找到工作人员？",
    ),
}


# Separate voices and utterances for a harder gate-identification test.
# Only the scoring harness sees these labels. No allowed-code list goes to ASR.
GATE_SPEAKERS = {f"voice-{sid}": (sid, 0) for sid in (7, 26, 47, 65, 84, 101)}
# Keep these short follow-ups separate from the original 16 gate prompts.
SPELL = {"A": ("字母 A。",), "B": ("字母 B。",), "deny": ("不是字母 B。",)}
# Separate follow-up, no preferred destination in the retry instructions.
# Compare the same voice and question (B12 index 02) with a comma, then
# check near numbers, a different letter and an explicit refusal.
RETRY = {
    "B12": ("B，一二登机口怎么去？",),
    "B2": ("B，二登机口怎么去？",),
    "A12": ("A，一二登机口怎么去？",),
    "B123": ("B，一二三登机口怎么去？",),
    "refusal": ("我不要去B，一二登机口。",),
}
GATES = {
    "B12": ("B十二登机口远吗？", "麻烦指一下B十二号登机口。", "B一二登机口怎么去？"),
    "A12": ("A十二号登机口在哪儿？",),
    "C36": ("能带我去C三十六登机口吗？",),
    "F8": ("F八登机口在第几层？",),
    "D15": ("请问D十五号登机口怎么去？",),
    "E27": ("现在去E二十七号登机口。",),
    "B21": ("B二十一号登机口还有多远？",),
    "B123": ("B一百二十三登机口怎么走？",),
    "112": ("一百一十二登机口在这层吗？",),
    "12": ("请带我去十二号登机口。",),
    "refusal": ("我不想去B十二登机口。", "不要导航到B十二登机口。"),
    "ambiguous": ("B十二还是A十二登机口？", "十二号还是二十一号登机口？"),
}


def render(root, folder, speakers=voice_pack.PAIRS, cases=CASES):
    """Write only the generated probes to a lab directory outside the project."""
    import soundfile as sf

    folder = Path(folder).resolve()
    folder.mkdir(exist_ok=True, parents=True)
    from hashlib import file_digest
    import json

    pack = voice_pack.load(root, so, "cpu")
    rows = []
    for voice, (sid, _) in speakers.items():
        for group, lines in cases.items():
            for number, reference in enumerate(lines):
                key = f"{voice}-{group}-{number:02}"
                audio = pack.generate(reference, sid=sid, speed=1.)
                pcm = resample(audio.samples, audio.sample_rate)
                assert np.isfinite(pcm).all() and RATE // 2 < len(pcm) < RATE * 12, key
                path = folder / (key + ".wav")
                sf.write(path, pcm, RATE)
                with path.open("rb") as data:
                    checksum = file_digest(data, "sha256").hexdigest()
                rows.append(dict(key=key, group=group, speaker=voice, reference=reference,
                                 sha256=checksum, samples=len(pcm)))
        print("Generated", voice, len(rows), flush=True)
    (folder / "manifest.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")


def noisy(wave, key):
    seed = int.from_bytes(sha256(key.encode()).digest()[:8], "little")
    rng = np.random.default_rng(seed)
    scale = np.sqrt(np.mean(wave**2)) / 10
    return np.clip(wave + rng.normal(size=wave.shape).astype(np.float32) * scale, -1, 1)
