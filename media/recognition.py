"""Acoustic corroboration for public Mandarin visitor queries.

A biased transducer may propose a public noun, never a complete replacement
sentence. Code letters must actually occur in an independent unformatted
decode of the audio. This module has no access to orders or user profiles.
"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest
import json
from pathlib import Path
from threading import BoundedSemaphore
import re
import unicodedata

import numpy as np
from pypinyin import lazy_pinyin
import sherpa_onnx as so

MODEL = "sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03"
REVIEW = "paraformer-zh-2023-03-28"
# No gate IDs, numbers, decisions, specific shops, answers or tenant data.
PUBLIC_TERMS = (
    "雨伞借还柜", "贵宾休息室", "登机口", "咖啡店", "跑鞋", "医疗站", "无障碍", "登机牌",
    "优惠券", "手提行李", "值机柜台", "储物柜", "航站楼", "问询处", "取票机", "航班",
    "洗手间", "直梯", "安检口", "登机门", "行李提取处", "电梯", "服务台", "机场快线",
    "运动外套", "冬季外套", "航班信息", "航班查询", "旅客服务", "客服中心", "离港大厅",
    "行李转盘", "机场巴士", "自助值机", "行李托运", "机场站", "便利店", "眼镜店", "试穿",
    "安全出口", "转机柜台", "充电站", "到达厅", "出发厅", "试衣间", "行李寄存处",
)
# Only bias the public catalogue decoder. No merchant SKU, grades, prices,
# quantities or measurements are added to the beam search.
CATALOG_TERMS = ("胸宽", "衣长", "袖长", "平铺", "袖口", "尺码", "库存", "有货", "多少钱", "价格",
                 "领口", "肩宽", "胸围")
HAN = re.compile(r"[\u4e00-\u9fff]{2,9}")
CONTROL = re.compile(
    r"[不无未勿莫没否别停取消要对错同意是行好拒绝能可]"
    r"|[零〇一幺二两三四五六七八九十百千萬万亿]|确认|购买|预约|退款|转账|密码|支付|订单|短信|授权|退订|折扣|登录"
)
CODE = re.compile(r"([A-Za-z]?)([0-9零〇一幺二三四五六七八九十百]+)(?=号?登机[口门])")
DIGITS = str.maketrans("零〇一幺二三四五六七八九", "001123456789")


def glossary(public_places):
    # Per-offer list from the public map and the permitted kiosk catalogue.
    # Do not cache names or ASR output between sessions.
    places = (s for s in public_places[:24] if isinstance(s, str) and HAN.fullmatch(s)
              and not CONTROL.search(s))
    return tuple(dict.fromkeys((*PUBLIC_TERMS, *places)))


def compact(text):
    return "".join(c for c in text if not c.isspace() and not unicodedata.category(c).startswith("P"))


def gate_digits(value):
    data = value.translate(DIGITS)
    if data.isascii() and data.isdecimal():
        return data
    hundred = re.fullmatch(r"([1-9])百(?:0([1-9])|([1-9])十([1-9])?)?", data)
    if hundred:
        return hundred[1] + (hundred[3] or "0") + (hundred[2] or hundred[4] or "0")
    match = re.fullmatch(r"([1-9]?)十([1-9]?)", data)
    if match:
        return (match[1] or "1") + (match[2] or "0")
    return None


def corroborate_gate(primary, unformatted):
    """Retain explicit identifiers. Only restore a missing acoustic letter."""
    a, b = compact(primary), compact(unformatted)
    left, right = list(CODE.finditer(a)), list(CODE.finditer(b))
    if len(left) != 1 or len(right) != 1:
        return primary
    p, r = left[0], right[0]
    if re.search(r"不|勿|别|取消|或|还是|否|拒绝|停止|百|千", a):
        return primary
    if p[1] or not r[1] or (r.start() and re.match("[a-zA-Z0-9]", b[r.start()-1])):
        return primary
    if a[:p.start()] != b[:r.start()] or a[p.end():] != b[r.end():]:
        return primary
    digits = gate_digits(p[2])
    if not digits or digits != gate_digits(r[2]):
        return primary
    # Map the matched span back without altering surrounding punctuation.
    positions = [i for i, c in enumerate(primary) if compact(c)]
    start, end = positions[p.start()], positions[p.end()-1]+1
    if primary[start:end] != p[2]:
        return primary
    return primary[:start] + r[1].upper() + digits + primary[end:]


# These are question endings, never decision or action words. Match by
# pronunciation only after the decoders agree on the full identifier and the
# entire preceding request. A different letter or number vetoes the change.
QUESTION_ENDINGS = ("在几楼", "在几层", "在第几层", "怎么走", "怎么去", "有多远", "在哪一层")


def ordinal_question(primary, raw, contextual, independent):
    """A spoken 一十 or 第十 can be formatted as 11 + a digit.

    Only retain a complete *unlettered* alternative heard by the contextual
    decoder. All three readings must say 十 with the same units and question.
    A missing letter is still missing. This can only ask for clarification.
    """
    first = re.fullmatch(r"1(1\d)(号?登机[口门](?:怎么[去走]|在哪(?:儿|里)?|在几[层楼]|还有多远))[?？。]?", primary)
    if not first or not re.fullmatch(r"(?:第|一)十[一二三四五六七八九]?" + first[2] + r"[?？。]?", contextual):
        return primary
    letters = set()
    for text in (raw, contextual, independent):
        heard = re.fullmatch(r"(?:([A-Za-z])\s*|第|一)?(十[一二三四五六七八九]?)" + first[2] + r"[?？。]?", text.strip())
        if not heard or gate_digits(heard[2]) != first[1]:
            return primary
        if heard[1]:
            letters.add(heard[1].upper())
    return contextual if len(letters) <= 1 else primary


def gate_question(primary, candidate):
    a, b = compact(primary), compact(candidate)
    m, n = list(CODE.finditer(a)), list(CODE.finditer(b))
    if len(m) != 1 or len(n) != 1:
        return primary
    p, q = m[0], n[0]
    if not p[1] or p[1].upper() != q[1].upper() or a[:p.start()] != b[:q.start()]:
        return primary
    number = gate_digits(p[2])
    if not number or number != gate_digits(q[2]):
        return primary
    left, right = a[p.end():], b[q.end():]
    for ending in QUESTION_ENDINGS:
        if not right.endswith(ending) or not re.fullmatch(r"号?登机[口门]", right[:-len(ending)]):
            continue
        before = left[-len(ending):]
        if (left[:-len(ending)] == right[:-len(ending)] and before != ending
                and HAN.fullmatch(before) and not CONTROL.search(before)
                and lazy_pinyin(before) == lazy_pinyin(ending) and primary.count(before) == 1):
            return primary.replace(before, ending, 1)
    return primary


GATE_WORD = re.compile(r"([A-Za-z]?)([0-9零〇一幺二三四五六七八九十百]+)(号?)([\u4e00-\u9fff]{2}[口门])")


# In short Mandarin questions a spoken letter may surface as one Han
# syllable before the number. Never infer the letter from this table.
# Require the same explicit letter in all three acoustic decoders.
_LETTER_SOUND = {"B": "bi", "C": "xi", "D": "di", "G": "ji", "P": "pi", "T": "ti"}


def initial_letter(primary, raw, contextual, independent):
    a = compact(primary)
    head = CODE.search(a)
    if not head or head.start() != 1 or head[1] or not re.fullmatch(
            r"号?登机[口门](?:怎么[走去]|在(?:哪儿?|哪里|几楼|哪一层)|还有多远|有多远|远吗)", a[head.end():]):
        return primary
    number = gate_digits(head[2])
    if not number or not re.fullmatch(r"[\u4e00-\u9fff]", a[0]) or CONTROL.search(a[0]):
        return primary
    if not primary.startswith(a[0] + head[2]):
        return primary
    letter = None
    for spelling in (raw, contextual, independent):
        b = compact(spelling)
        code = CODE.match(b)
        if not code or not code[1] or gate_digits(code[2]) != number or b[code.end():] != a[head.end():]:
            return primary
        if letter and code[1].upper() != letter:
            return primary
        letter = code[1].upper()
    if _LETTER_SOUND.get(letter) != lazy_pinyin(a[0])[0]:
        return primary
    return letter + primary[1:]


def gate_conflict(primary, unformatted):
    """Veto conflicting readings. Do not supply or change an identifier."""
    a, b = compact(primary), compact(unformatted)
    left = list(CODE.finditer(a))
    if len(left) != 1:
        return False
    p = left[0]
    # Keep an explicit refusal for the normal refusal path. A stair
    # preference or a choice of transport must not waive verification.
    if re.search(r"(?:不(?:要|用|想|是)|别|勿|不)(?:带我|帮我)?(?:去|到|前往|导航到)$", a[:p.start()]):
        return False
    if not b:
        return True
    # An unformatted decode can write a homophone of 登机口. Use this
    # evidence only to withhold action, never to generate a route.
    right = [m for m in GATE_WORD.finditer(b)
             if lazy_pinyin(m[4]) in (["deng", "ji", "kou"], ["deng", "ji", "men"])]
    if not right:
        return False
    if len(right) != 1:
        return True
    q = right[0]
    warnings = r"不(?:要|用|去|想|是)|别去|勿|取消|拒绝|停止|还是|或者"
    if set(re.findall(warnings, b)) - set(re.findall(warnings, a)):
        return True
    x, y = gate_digits(p[2]), gate_digits(q[2])
    # A dropped 一 before 百 is common. Never turn 百一十二 into 十二,
    # even when the unformatted numeral itself cannot be parsed.
    if "百" in q[2] and (not x or not y or x != y):
        return True
    if p[1] and q[1] and p[1].upper() != q[1].upper():
        return True
    # Even a clarification about the wrong number can be misleading.
    # If a raw letter was dropped as well, withhold a shorter conflicting
    # identifier. The special 一十 / 第十 ordinal is handled separately.
    if x and y and x != y:
        return bool(p[1] or len(y) > len(x) or
                    (q[1] and not ("十" in q[2] and x == "1" + y)))
    return False


def gate_word(primary, candidate):
    """Only repair a homophone of the noun, never touch digits or letters."""
    a, b = compact(primary), compact(candidate)
    first, second = list(GATE_WORD.finditer(a)), list(GATE_WORD.finditer(b))
    if len(first) != 1 or len(second) != 1:
        return primary
    p, q = first[0], second[0]
    if (q[4] not in ("登机口", "登机门") or p[4][-1] != q[4][-1] or p[4] == q[4] or
            p[1].upper() != q[1].upper() or p[3] != q[3] or not gate_digits(p[2]) or
            gate_digits(p[2]) != gate_digits(q[2]) or a[:p.start()] != b[:q.start()] or
            a[p.end():] != b[q.end():] or primary.count(p[4]) != 1 or CONTROL.search(p[4])):
        return primary
    if lazy_pinyin(p[4]) == lazy_pinyin(q[4]) and sum(x != y for x, y in zip(p[4], q[4])) == 1:
        return primary.replace(p[4], q[4], 1)
    return primary


def select_noun(primary, candidate, terms):
    """Require matching context on both sides, plus phonetic agreement."""
    a, b = compact(primary), compact(candidate)
    if a != b and len(a) <= 96 and ("登机口" in b or "登机门" in b):
        fixed = gate_word(primary, candidate)
        if fixed != primary:
            return fixed
    if a == b or len(a) != len(b) or len(a) > 96:
        return primary
    choices = set()
    for term in terms:
        if term not in b or term in a:
            continue
        start = b.index(term)
        end = start + len(term)
        if a[:start] != b[:start] or a[end:] != b[end:]:
            continue
        fragment = a[start:end]
        # A recognized public item must not be changed to its homophone.
        if not HAN.fullmatch(fragment) or fragment in terms:
            continue
        edits = [(x, y) for x, y in zip(fragment, term) if x != y]
        if len(edits) >= len(term) or any(CONTROL.search(x+y) for x, y in edits):
            continue
        # Only isolated CJK syllables, not the whole user phrase. Longer names
        # permit one differing syllable if all remaining syllables agree.
        disagreements = sum(x != y for x, y in zip(lazy_pinyin(fragment), lazy_pinyin(term)))
        if disagreements and (len(term) < 4 or disagreements > 1 or len(edits) > 2):
            continue
        if primary.count(fragment) == 1:
            choices.add(primary.replace(fragment, term, 1))
    return choices.pop() if len(choices) == 1 else primary


def aligned(pcm):
    # Stabilise the first feature frames without removing a weak consonant.
    # Only the second decode sees this bounded view. The first is untouched.
    n = len(pcm) // 160
    if n < 4:
        return pcm
    rms = np.sqrt(np.mean(pcm[:160*n].reshape(n, 160)**2, axis=1))
    active = np.flatnonzero(rms > max(.002, np.percentile(rms, 95) * .06))
    if not len(active):
        return pcm
    start, finish = active[0]*160 - 960, (active[-1]+1)*160 + 1760
    return np.pad(pcm[max(0, start):finish], (max(0, -start), max(0, finish-len(pcm))))


def _letter_pause(result, pcm, raw, digit):
    """A late gap can separate two digits, not the letter from the first."""
    tokens = [compact(t) for t in getattr(result, "tokens", ())]
    stamps = getattr(result, "timestamps", ())
    if not len(stamps) or len(tokens) != len(stamps) or "".join(tokens) != raw or digit < 1:
        return None
    # Token times (seconds) mark onsets, not complete phoneme boundaries.
    # Ignore whitespace tokens and never use sentence punctuation as a gap.
    frames = [round(t * 100) for token, t in zip(tokens, stamps) for _ in token]
    a, b = frames[digit-1:digit+1]
    n = len(pcm) // 160
    if not 0 <= a < b-12 or b+2 > n:
        return None
    rms = np.sqrt(np.mean(pcm[:160*n].reshape(n, 160)**2, axis=1))
    shoulders = min(rms[a:a+11].max(), rms[b-2:b+12].max())
    # A brief consonant closure or a weak voice alone isn't a pause.
    # Require 80 ms at least 18 dB below each shoulder and 22 below peak.
    threshold = min(shoulders * .125, rms.max() * .079)
    quiet = 0
    for pos, level in enumerate(rms[a+6:b+2], start=a+6):
        quiet = quiet + 1 if level < threshold else 0
        if quiet >= 8:
            gap = pos + 1 - quiet
            # With an /i/ final, one digit can be absorbed in the vowel.
            # A long pre-pause run may span more than one syllable. Use
            # the preceding onset as secondary evidence when available.
            # These conservative bounds can only request clarification.
            ahead = gap - a
            extended = digit >= 2 and gap - frames[digit-2] >= 56
            return "late" if ahead >= 24 or (ahead >= 20 and extended) else "early"
    return None


def literal_yao(primary, raw, contextual, independent):
    """Only affirm what the primary already said, with matching full turns."""
    a, b, c, d = (compact(x).upper() for x in (primary, raw, contextual, independent))
    if not b or b != c or b != d:
        return False
    m = re.fullmatch(r"((?:请问|请)?(?:带我去|我要去|带我到|去|到)?[A-Z])"
                     r"(幺[零一幺二三四五六七八九]{1,3})"
                     r"(号?登机[口门](?:怎么[走去]|在哪[儿里]?|在几[层楼]|还有多远|有多远|远吗)?)", b)
    return bool(m and a == m[1] + gate_digits(m[2]) + m[3])


def short_gate(primary):
    """A single digit adjacent to an /i/-final letter is not self-verifying.

    B 二 and B 一二 can yield the very same token sequence in all decoders.
    Preserve the literal reading for review. A letter and a separate number
    received as two utterances do not pass through here as a combined code.
    """
    text = unicodedata.normalize("NFKC", primary).strip()
    short = r"(?<![A-Za-z0-9])(?:[BCDEGPTVZ])\s*[-,]?\s*[0-9零〇一幺二两三四五六七八九]"
    if re.fullmatch(short + r"[、。.?!…]*", text, re.I):
        return True
    match = re.search(short + r"\s*号?\s*登机[口门]", text, re.I)
    if not match:
        return False
    # Keep refusals and explicit alternatives on the no-action path, with
    # no draft containing one half of a choice.
    return not re.search(r"不(?:要|用|想|是|去)|别去|勿|取消|拒绝|停止|还是|或者", text)


def fragmented_number(primary):
    """A numeral's homophone inside a gate code must not become a shorter code."""
    # Inspect the gap after a maximal number, not just the syllable
    # before it. An isolated, damaged digit must not resolve to an exact
    # match for a shorter published gate. Never replace it with a guess.
    text = unicodedata.normalize("NFKC", primary)
    for token in re.finditer(r"(?<![A-Za-z0-9])[A-Za-z]\s*[-,、]?\s*[0-9零〇一幺二三四五六七八九十百千]+", text):
        tail = re.match(r"[\s,、]*([\u3400-\u9fff]{1,3}?)\s*登机[口门]", text[token.end():])
        if tail and not re.fullmatch(r"[号號]的?|的|[一幺二三四五六七八九十百千零]+号?|航站楼|到|距|距离|离|至", tail[1]):
            return True
    for m in GATE_WORD.finditer(compact(primary)):
        if m[1] or m.start() < 2:
            continue
        letter, sound = m.string[m.start()-2:m.start()]
        if (lazy_pinyin(sound)[0] in ("shi", "yao", "bai")
                and (re.fullmatch("[A-Za-z]", letter) or lazy_pinyin(letter)[0] in _LETTER_SOUND.values())
                and lazy_pinyin(m[4]) in (["deng", "ji", "kou"], ["deng", "ji", "men"])):
            return True
    return False


def longer_number(primary, contextual, independent):
    """A repeated digit normalized away by both primary passes needs review."""
    def read(text):
        hit = list(CODE.finditer(compact(text)))
        return (gate_digits(hit[0][2]) or "") if len(hit) == 1 else ""
    a, b, c = map(read, (primary, contextual, independent))
    return bool(a and b == c and len(b) > len(a))


def raw_gate(recognizer, pcm, primary="", *, verify=None):
    stream = recognizer.create_stream()
    stream.set_option("use_itn", "0")
    samples = aligned(pcm)
    stream.accept_waveform(16000, samples)
    recognizer.decode_stream(stream)
    result = stream.result
    text = re.sub(r"<\|.*?\|>", "", result.text).strip()
    raw = compact(text)
    code = CODE.search(compact(primary))
    for m in GATE_WORD.finditer(raw):
        # An /i/ at the end of a letter can absorb the first 一 of
        # a digit sequence. Two identical decodes can both be short.
        # Never insert a digit. Withhold unverified acoustic evidence.
        if not m[2].startswith(("一", "幺")) or "十" in m[2] or "百" in m[2]:
            continue
        letter = m[1] or (code[1] if code else "")
        if letter and letter.upper() in "BCDEGPTVZ":
            pause = _letter_pause(result, samples, raw, m.start(2)) if m[1] else None
            # 幺 has its own onset. It does not require silence. A gap
            # late enough to hide a repeated digit still warrants review.
            if m[2][0] == "一" and pause != "early":
                return ""
            if pause == "late" and m[2][0] == "幺":
                if not verify or not literal_yao(primary, text, *verify()):
                    return ""
    return text


# A general-reading improvement needs stricter agreement than a known
# public noun. Never combine fragments from differing alternatives.
PROTECTED_PHRASE = re.compile(
    r"授权|用户|密码|同意|我想|确认|账户|取消|拒绝|购买|支付|预约|转账|申请|退款|短信|别去|请勿|"
    r"登机|下单|订单|导航|手机号|卡号|号码|验[证正]|折[扣价]|改[签动]|邮箱|口令|登录|退订|"
    r"不|勿|没|否|禁止|拒|放弃|停止|撤销|关闭|开启|上传|录音|相机|拍照|人脸|摄像|订票|联系|删除"
)
PROTECTED_CHAR = re.compile(r"[的地得么吗在再它他她为会该里那里哪左右上下前后男女开关真假敢去到由出入和办付给拿用想需说许禁改问差还送退向进往来]")


# An acoustic hint is not an instruction. Restrict catalogue repairs to
# a whole, read-only question with a unique, directly heard product name.
_QUERY_START = re.compile(
    r"(?:请问|麻烦|请)?(?:帮我)?(?:查询|查看|查下|查|看下|看看|检查)?"
)
_QUERY_END = re.compile(r"的?(库存|价格|多少钱|有货|有库存)(?:吗|呢)?[。？！?!，,、\s]*$")


def _lookup_prefix(s):
    # Some engines transcribe 请查 as 警察. A prefix may be compared
    # phonetically, but never rewritten in the visitor's transcript.
    return _QUERY_START.fullmatch(s) or (len(s) == 2 and HAN.fullmatch(s) and
            tuple(lazy_pinyin(s)) in {("qing", "cha"), ("jing", "cha")})


def catalog_question(primary, candidate, products, terms):
    """Keep surrounding words verbatim. Never resolve an ambiguous homophone."""
    if not products or not primary or primary == candidate or max(len(primary), len(candidate)) > 40:
        return primary
    a, b = primary.strip(), candidate.strip()
    if any(PROTECTED_PHRASE.search(s) or CONTROL.search(s) for s in (a, b)):
        return primary
    left, right = _QUERY_END.search(a), _QUERY_END.search(b)
    if not left or not right or left[1] != right[1]:
        return primary
    a, b = a[:left.start()], b[:right.start()]
    if any(a.endswith(t) for t in terms):
        return primary
    matches = set()
    for name in products:
        n = len(name)
        if n < 3 or name not in terms or not b.endswith(name):
            continue
        if not (_lookup_prefix(a[:-n]) and _lookup_prefix(b[:-n])):
            continue
        word = a[-n:]
        if len(word) != n or not HAN.fullmatch(word) or primary.count(word) != 1:
            continue
        edits = [(x, y) for x, y in zip(word, name) if x != y]
        if not edits or len(edits) >= n or any(PROTECTED_CHAR.search(x + y) for x, y in edits):
            continue
        syllables = lazy_pinyin(name)
        if any(other != name and len(other) == n and lazy_pinyin(other) == syllables for other in terms):
            continue
        if a[:-n] == b[:-n] and left[0].strip("。？！?!，,、 ") == right[0].strip("。？！?!，,、 "):
            # Identical surroundings: retain the standard noun evidence rule.
            if select_noun(primary, candidate, (name,)) == primary:
                continue
        elif len(edits) > min(2, n - 2) or lazy_pinyin(word) != syllables:
            # Different surroundings: require every syllable to match.
            continue
        matches.add(primary.replace(word, name, 1))
    return matches.pop() if len(matches) == 1 else primary


# A second decoder can corroborate the pronunciation even if neither
# recognizer found the store spelling. This is a prompt for the visitor,
# never a transcript correction or a best-guess selection.
_SOUND_END = re.compile(r"的?(还?有库存|还?有货|价格|库存|多少钱)(?:吗|呢|嘛)?[。？！?!，,、\s]*$")
_SIZED_END = re.compile(
    r"的?((?:[SML]|XS|X{1,4}L|[2-9二两三四五六七八九]XL)(?:码|号)?的?(?:平铺)?"
    r"(?:胸宽|衣长|袖长|有货|库存))(?:呢|吗|多少|是多少)?[。？！?!，,、\s]*$", re.I
)
_SPOKEN_MULTIPLIER = str.maketrans("二两三四五六七八九", "223456789")
_AMBIGUOUS_GRADE = re.compile(
    r"(?<![a-z])s\s*x\s*[sl](?![a-z])|"
    r"[儿尔耳而似寺丝式自衫散伞山舞午柳流]\s*x\s*[sl]|[0-9一二两三四五六七八九十x]\s*[,，、。:：；;]\s*x\s*[sl]", re.I
)
_CHECK_ONCE = re.compile(r"(?:请问|麻烦|请)?(?:帮我)?(?:查|看)一下")


def complete_title(head, tail, products):
    """No substitution, no guessed suffix, no hidden selection or purchase."""
    stem = head.strip().removesuffix("。")
    text = stem + tail.strip()
    if len(text) > 40 or _AMBIGUOUS_GRADE.search(text) or PROTECTED_PHRASE.search(text):
        return None
    full = [item for item in products if item in text]
    if len(full) != 1 or not full[0].startswith(stem) or not text.startswith(full[0]):
        return None
    rest = text[len(full[0]):]
    if 1 <= len(full[0]) - len(stem) <= 2 and (_SIZED_END.fullmatch(rest) or _SOUND_END.fullmatch(rest)):
        return text
    return None


def _sound_fragment(sentence, length):
    if not isinstance(sentence, str) or len(sentence) > 40 or PROTECTED_PHRASE.search(sentence):
        return None
    end = _SOUND_END.search(sentence)
    if not end and not _AMBIGUOUS_GRADE.search(sentence):
        end = _SIZED_END.search(sentence)
    if not end or end.start() < length:
        return None
    head = sentence[:end.start()]
    lead, word = head[:-length], head[-length:]
    if not (_lookup_prefix(lead) or _CHECK_ONCE.fullmatch(lead)):
        return None
    if not HAN.fullmatch(word) or CONTROL.search(word) or sentence.count(word) != 1:
        return None
    return word, end[1].removeprefix("还").upper().translate(_SPOKEN_MULTIPLIER)


def sound_options(text, products, terms):
    """Return just one unique span and all its authorized homophones."""
    if not products or len(products) > 12 or any(name in text for name in products):
        return None
    matches = []
    for length in {len(s) for s in products if 3 <= len(s) <= 9}:
        part = _sound_fragment(text, length)
        if not part or part[0] in terms:
            continue
        word, intent = part
        reading = lazy_pinyin(word)
        same = {s for s in terms if len(s) == length and lazy_pinyin(s) == reading}
        # Don't rank them, truncate a tie, or borrow the name of a place.
        if not 1 <= len(same) <= 3 or not same.issubset(products):
            continue
        def safe(name):
            changes = [x + y for x, y in zip(word, name) if x != y]
            return (1 <= len(changes) <= min(3, length - 2) and
                    not any(PROTECTED_CHAR.search(pair) for pair in changes))
        if all(safe(s) for s in same):
            matches.append((word, intent, sorted(same)))
    return matches[0] if len(matches) == 1 else None


def catalog_sounds(primary, contextual, products, terms):
    if not products or not contextual:
        return False
    match = sound_options(primary, products, terms)
    if not match:
        return False
    word, intent, options = match
    proof = _sound_fragment(re.sub(r"\s+", "", contextual), len(word))
    if not proof or proof[1] != intent or lazy_pinyin(proof[0]) != lazy_pinyin(word):
        return False
    return not any(name in contextual and name not in options for name in products)


# A change in pronunciation requires two matching, complete readings and
# two unchanged characters on each side. Exclude commands, shopping,
# numbers, locations and the current session's public vocabulary.
_TASK_OR_NUMBER = re.compile(
    r"[零〇一幺二两三四五六七八九十百千万萬亿]|查|货|库存|余量|还剩|折扣|优惠|试穿|镜框|外套|套装|付款|路线|带我|"
    r"位置|方向|服务台|柜台|医疗|几楼|价格|语音|机口|售后|退|换|维修|金额|航班|虚拟|门店|咖啡|"
    r"店|机场|卖|跑鞋|卡|规格|电视|尺码|请|帮我|给我|费用|订|买|商品|会员|衣长|胸宽|袖长|"
    r"尺寸|多少钱|价格表|报价|价钱|售价|手册|说明书|验证|扫码|手机|通知|"
    r"去|走|到达|在哪|入口|出口|问路|车站|门号|登[记机]|人工|工单|发票|收款|转人工|转接|"
    r"名字|姓名|姓氏|联系人|地址|电话|证件|身份证|账号|验证码|不可|别|无须|无需|未曾|开关|打开|播放|"
    r"开户|客户|音色|关机|开机|停|带路|加购|购[买票]|票号|门票|介绍|前台|交通|听译|互译|"
    r"解锁|呼叫|扣款|更改|如何|咨询|收据|住址|佣金|联系方式|询价|退款|钱|余额|放弃|冻结|销户"
)


def anchored_homophone(primary, contextual, independent, public):
    """One interior, same-sounding word between two unique matching anchors.

    Secondary readings can differ elsewhere, e.g. on a sentence ending.
    Never borrow that ending or edit commands, numbers or public terms.
    """
    words = tuple(compact(s) for s in (primary, contextual, independent))
    base, left, right = words

    def protected(s):
        return (PROTECTED_PHRASE.search(s) or _TASK_OR_NUMBER.search(s)
                or any(term in s for term in public))

    if base in (left, right) or not 5 <= len(base) <= 56:
        return primary
    if any(abs(len(base) - len(s)) > 2 or not re.fullmatch(r"[\u4e00-\u9fff]+", s)
           or protected(s) for s in words):
        return primary
    pos = [i for i, c in enumerate(primary) if compact(c)]

    def anchors(s, size):
        index = {}
        for j in range(1, len(s) - size):
            key = s[j-1], s[j+size]
            index[key] = None if key in index else s[j:j+size]
        return index

    change = None
    for size in (1, 2):
        first, second, third = (anchors(s, size) for s in words)
        for i in range(1, len(base) - size):
            end = i + size
            if pos[end] - pos[i-1] != size + 1:
                continue
            key = base[i-1], base[end]
            x, y = first[key], second.get(key)
            if not x or not y or y != third.get(key):
                continue
            if (any(a == b for a, b in zip(x, y)) or CONTROL.search(x+y)
                    or PROTECTED_CHAR.search(x+y) or lazy_pinyin(x) != lazy_pinyin(y)):
                continue
            if change is not None:
                return primary
            change = primary[:pos[i]] + y + primary[pos[end]:]
    return change if change and not protected(compact(change)) else primary


def consensus(primary, contextual, independent, *, public=()):
    """Keep layout. Require two identical readings for every changed span."""
    base, second, third = (compact(text) for text in (primary, contextual, independent))
    if not 5 <= len(base) <= 56 or base in (second, third) or not second or not third:
        return primary
    if second != third or len(base) != len(second):
        return anchored_homophone(primary, contextual, independent, public)
    if not re.fullmatch(r"[\u4e00-\u9fff]+", base + second):
        return primary
    if PROTECTED_PHRASE.search(base) or PROTECTED_PHRASE.search(second):
        return primary
    edits = [(i, x, y) for i, (x, y) in enumerate(zip(base, second)) if x != y]
    if len(edits) > 1 + len(base) / 5:
        return primary
    positions = [i for i, c in enumerate(primary) if compact(c)]
    result = list(primary)
    for i, x, y in edits:
        if CONTROL.search(x+y) or PROTECTED_CHAR.search(x+y):
            continue
        if lazy_pinyin(x) != lazy_pinyin(y):
            if len(edits) != 1 or i < 2 or i + 2 >= len(base):
                continue
            if positions[i+2] - positions[i-2] != 4 or _TASK_OR_NUMBER.search(base) or _TASK_OR_NUMBER.search(second):
                continue
            if any(word in base or word in second for word in public):
                continue
        result[positions[i]] = y
    checked = "".join(result)
    return primary if PROTECTED_PHRASE.search(compact(checked)) else checked


_GRADE = re.compile(
    r"的?(?P<label>[SML]|XS|X{1,4}L|[2-9二两三四五六七八九]XL)(?:码|号|马)?的?(?:平铺)?"
    r"(?P<term>胸宽|衣长|袖长|衣掌|胸款|胸垮|衣涨|一掌|一长|袖掌|袖涨|衣裳|袖章|有货|库存|价格)"
    r"(?P<tail>多少|是多少|多长|多宽|呢|吗)?$", re.I
)


def apparel_review(primary, context, independent, products):
    """A spoken size never changes to another grade, even by majority.

    A correction here still goes through the named-product card. Disputed
    sizes offer only an editable draft. A corrupted question, other command
    or second product cannot get a guessed size from these decoders.
    """
    base = compact(primary)
    names = [name for name in products if name in base]
    if len(names) != 1 or base.count(names[0]) != 1 or len(primary) > 40:
        return None
    name = names[0]
    prefix, _, detail = base.partition(name)
    if _AMBIGUOUS_GRADE.search(primary):
        # The digit itself must already be explicit and both complete
        # alternatives must confirm the same question and grade.
        if not re.search(r"[2-9二两三四五六七八九]\s*[,，]\s*x\s*[sl]", primary, re.I):
            return primary, "size_review"
        if not context or not independent:
            return primary, "size_review"
    first = _GRADE.fullmatch(detail)
    if not first:
        return (primary, "size_review") if _AMBIGUOUS_GRADE.search(primary) else None

    def grade(value):
        return value["label"].upper().translate(_SPOKEN_MULTIPLIER)

    others = []
    for alternative in (context, independent):
        lead, heard, suffix = compact(alternative).partition(name)
        match = _GRADE.fullmatch(suffix) if heard else None
        if match and grade(match) != grade(first):
            return primary, "size_review"
        if match and lead == prefix:
            others.append(match)

    # Strictly read-only sentences. Don't turn another attribute or a
    # measurement of the wearer into a garment measurement.
    eligible = (_lookup_prefix(prefix) or _CHECK_ONCE.fullmatch(prefix)
                or prefix in ("我想知道", "告诉我", "帮我看看", "我想查", "我想查询", "想查"))
    if _AMBIGUOUS_GRADE.search(primary):
        if eligible and len(others) == 2 and all(
                o["term"] == first["term"] and o["tail"] == first["tail"] for o in others):
            return re.sub(r"(?<=[2-9二两三四五六七八九])\s*[,，]\s*(?=x\s*[sl])", "", primary,
                          count=1, flags=re.I), "measurement"
        return primary, "size_review"
    if not eligible or len(others) != 2 or any(o["tail"] != first["tail"] for o in others):
        return None
    heard = first["term"]
    actual = others[0]["term"]
    if (actual not in ("胸宽", "衣长", "袖长") or heard == actual
            or heard not in ("胸款", "衣掌", "衣涨", "一掌", "一长", "袖掌", "袖涨")
            or primary.count(heard) != 1 or lazy_pinyin(heard) != lazy_pinyin(actual)
            or lazy_pinyin(others[1]["term"]) != lazy_pinyin(actual)):
        return None
    return primary.replace(heard, actual, 1), "measurement"


_MEASUREMENT = re.compile(
    r"(?:的)?(?:[SML]|XS|X{1,4}L|[2-6二两三四五六]XL)(?:码|号)?(?:的)?(?:平铺)?"
    r"(?P<term>胸宽|衣长|袖长)(?:多少|是多少|多长|多宽|呢|吗)?$",
    re.I
)


def measurement_term(primary, contextual, independent, products):
    """Repair a measurement homophone with two identical full alternatives."""
    a, b, c = map(compact, (primary, contextual, independent))
    if not 8 <= len(a) <= 40 or len(a) != len(b) or b != c or a == b:
        return primary
    if any(PROTECTED_PHRASE.search(value) for value in (a, b)):
        return primary
    names = [name for name in products if a.count(name) == 1 and b.count(name) == 1]
    if len(names) != 1:
        return primary
    name = names[0]
    index = b.index(name) + len(name)
    if a[:index] != b[:index]:
        return primary
    match = _MEASUREMENT.fullmatch(b[index:])
    if not match:
        return primary
    start, end = (index + pos for pos in match.span("term"))
    incorrect, correct = a[start:end], b[start:end]
    if a[:start] != b[:start] or a[end:] != b[end:]:
        return primary
    if incorrect in ("胸围", "肩宽", "身长", "衣长", "袖长", "胸宽", "尺寸"):
        return primary
    if lazy_pinyin(incorrect) != lazy_pinyin(correct) or CONTROL.search(incorrect):
        return primary
    positions = [i for i, char in enumerate(primary) if compact(char)]
    if positions[end - 1] - positions[start] != end - start - 1:
        return primary
    return primary[:positions[start]] + correct + primary[positions[end - 1] + 1:]


def checked_asset(root, folder, name, sha):
    file = root / folder / name
    if file.is_symlink() or not file.resolve().is_relative_to(root.resolve()):
        raise ValueError("Invalid ASR path")
    with file.open("rb") as f:
        if file_digest(f, "sha256").hexdigest() != sha:
            raise ValueError("ASR checksum mismatch")
    return str(file)


class OptionalDecoder:
    def __init__(self, name):
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix=name)
        self.free = BoundedSemaphore(1)

    def submit(self, pcm, terms):
        # Never retain a future with the last visitor's transcript or queue
        # multiple utterances when this optional decoder falls behind.
        if not self.free.acquire(blocking=False):
            return None
        try:
            job = self.worker.submit(self.decode, pcm, terms)
        except RuntimeError:
            self.free.release()
            return None
        job.add_done_callback(lambda _: self.free.release())
        return job


class IndependentDecoder(OptionalDecoder):
    """No hotwords or place list. Only used for agreement on Mandarin."""
    def __init__(self, root):
        items = json.loads(Path(__file__).with_name("models.lock.json").read_text("utf8"))["models"]
        assets = {m["path"]: m["sha256"] for m in items}

        def asset(name):
            return checked_asset(root, REVIEW, name, assets[REVIEW + "/" + name])

        self.model = so.OfflineRecognizer.from_paraformer(
            paraformer=asset("model.int8.onnx"), tokens=asset("tokens.txt"), num_threads=2,
        )
        super().__init__("asr-review")

    def decode(self, pcm, _terms):
        stream = self.model.create_stream()
        stream.accept_waveform(16000, pcm)
        self.model.decode_stream(stream)
        return stream.result.text


class ContextDecoder(OptionalDecoder):
    def __init__(self, root):
        hashes = json.loads(Path(__file__).with_name("models.lock.json").read_text("utf8"))["extracted"][MODEL]

        def asset(name):
            return checked_asset(root, MODEL, name, hashes[name])

        tokens = asset("tokens.txt")
        self.tokens = frozenset(line.split()[0] for line in Path(tokens).read_text("utf8").splitlines() if line.strip())
        self.model = so.OfflineRecognizer.from_transducer(
            encoder=asset("encoder-epoch-99-avg-1.int8.onnx"),
            decoder=asset("decoder-epoch-99-avg-1.onnx"),
            joiner=asset("joiner-epoch-99-avg-1.int8.onnx"), tokens=tokens, num_threads=3,
            decoding_method="modified_beam_search", max_active_paths=8, hotwords_score=3.5,
        )
        super().__init__("asr-context")

    def decode(self, pcm, terms):
        bias = "/".join(" ".join("▁"+c for c in term) for term in terms
                        if all("▁"+c in self.tokens for c in term))
        stream = self.model.create_stream(bias)
        stream.accept_waveform(16000, pcm)
        self.model.decode_stream(stream)
        return stream.result.text
