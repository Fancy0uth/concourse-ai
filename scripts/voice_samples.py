"""Controlled multilingual speech probes. Never accept recordings or visitor text."""
import re
from fractions import Fraction

import av
import numpy as np
from aiortc.codecs.opus import OpusEncoder, OpusDecoder
from aiortc.jitterbuffer import JitterFrame

from speech import INTERPRETER_SEED, INTERPRETER_SPEED, RATE, resample

# The first 24 prompts informed the speed choice. Keep the subsequent
# validation phrases separate. A shared keyword is not a human quality grade.
PROMPTS = [
    ('ja', 'すみません、コーヒーショップはどこですか？', 'カフェ|コーヒー'),
    ('ja', 'コーヒー店はどこですか？', 'カフェ|コーヒー'),
    ('ko', '안녕하세요. 커피숍이 어디에 있나요?', '커피|카페'),
    ('ko', '커피숍이 어디인가요?', '커피|카페'),
    ('ja', 'エレベーターはどこですか？', 'エレベータ'),
    ('ja', '車椅子を借りたいです。', '車椅子|車いす|くるまいす'),
    ('ja', '荷物を預けたいです。', '荷物|にもつ'),
    ('ja', '駅まで何分かかりますか？', '駅|えき'),
    ('ko', '엘리베이터가 어디에 있나요?', '엘리베이터'),
    ('ko', '휠체어를 빌리고 싶어요.', '휠체어'),
    ('ko', '짐을 맡길 수 있나요?', '짐'),
    ('ko', '가까운 역이 어디에 있나요?', '역'),
    ('ja', 'トイレはどこにありますか？', 'トイレ'),
    ('ko', '화장실이 어디에 있나요?', '화장실'),
    ('ja', '出口へ案内してください。', '出口|でぐち'),
    ('ko', '출구로 안내해 주세요.', '출구'),
    ('ja', '水を買いたいです。', '水|みず'),
    ('ko', '물을 사고 싶어요.', '물'),
    ('ja', 'この靴はありますか？', '靴|くつ'),
    ('ko', '이 신발이 있나요?', '신발'),
    ('ja', '案内所までお願いします。', '案内所|あんないじょ'),
    ('ko', '안내소에 가고 싶어요.', '안내소'),
    ('ja', 'レストランを探しています。', 'レストラン'),
    ('ko', '식당을 찾고 있어요.', '식당'),
    ('ja', '切符はどこで買えますか？', '切符|きっぷ|キップ'),
    ('ko', '표는 어디에서 살 수 있어요?', '표'),
    ('ja', '赤い帽子を探しています。', '帽子|ぼうし'),
    ('ko', '빨간 모자를 찾고 있어요.', '모자'),
    ('ja', 'バス停まで歩けますか？', 'バス停|バスてい'),
    ('ko', '버스 정류장까지 걸어갈 수 있나요?', '정류장'),
    ('ja', '傘を借りられますか？', '傘|かさ'),
    ('ko', '우산을 빌릴 수 있나요?', '우산'),
    ('ja', '二階に本屋はありますか？', '本屋|ほんや'),
    ('ko', '이 층에 서점이 있나요?', '서점'),
    ('ja', '予約を変更したいです。', '予約|よやく'),
    ('ko', '예약을 변경하고 싶어요.', '예약'),
]


def opus_roundtrip(samples):
    encoder, decoder = OpusEncoder(), OpusDecoder()
    chunks = []
    # Match the 48 kHz mono, 20 ms transport and add silent lead-in/tail
    # for the codec. The browser receives its own independent four trials.
    pcm = resample(samples, RATE, 48000)
    pcm = np.pad(np.clip(pcm * 32767, -32767, 32767).astype(np.int16), (960 * 12, 960 * 16))
    for offset in range(0, len(pcm) - 959, 960):
        frame = av.AudioFrame.from_ndarray(pcm[None, offset:offset + 960], format="s16", layout="mono")
        frame.pts = offset
        frame.sample_rate = 48000
        frame.time_base = Fraction(1, 48000)
        packets, pts = encoder.encode(frame)
        for packet in packets:
            for audio in decoder.decode(JitterFrame(packet, pts)):
                # OpusDecoder in aiortc emits packed stereo.
                if audio.format.name != "s16" or audio.layout.name != "stereo":
                    raise ValueError("Unexpected codec output")
                chunks.append(audio.to_ndarray()[0][::2])
    decoded = resample(np.concatenate(chunks).astype("float32") / 32768, 48000, RATE)
    hits = np.flatnonzero(np.abs(decoded) > .016)
    if not len(hits):
        raise ValueError("No decoded speech")
    return decoded[max(0, hits[0] - 2000):hits[-1] + 4500]


def measure_prompts(speech):
    rows = []
    for i, (lang, text, keyword) in enumerate(PROMPTS):
        signal = speech.synthesize(text, lang)
        direct, direct_lang = speech.recognize(signal)
        decoded, decoded_lang = speech.recognize(opus_roundtrip(signal))
        rows.append({
            "group": "development" if i < 24 else "additional",
            "lang": lang, "reference": text, "keyword": keyword,
            "direct": direct, "directLanguage": direct_lang,
            "decoded": decoded, "decodedLanguage": decoded_lang,
            "directMatch": direct_lang == lang and bool(re.search(keyword, direct.replace(" ", ""))),
            "decodedMatch": decoded_lang == lang and bool(re.search(keyword, decoded.replace(" ", ""))),
        })
    stats = {}
    for key in ("development", "additional"):
        group = [r for r in rows if r["group"] == key]
        stats[key] = {
            "n": len(group),
            "direct": sum(r["directMatch"] for r in group),
            "decoded": sum(r["decodedMatch"] for r in group),
            "both": sum(r["directMatch"] and r["decodedMatch"] for r in group),
        }
    return {"seed": INTERPRETER_SEED, "speed": INTERPRETER_SPEED, "stats": stats, "samples": rows}
