"""Local speech only. PCM at the interface is mono 16 kHz float32."""
from pathlib import Path
from collections import deque
import math
import os
import voice_pack
import re
import time
import unicodedata
from threading import Lock, RLock

import numpy as np
from scipy.signal import resample_poly
import sherpa_onnx as so
import recognition

RATE = 16000
# Supertonic seeds its acoustic noise per call. Stable input should keep
# the same pronunciation when a visitor replays a translation.
INTERPRETER_SEED = 42
INTERPRETER_SPEED = {"ja": 1.02, "ko": 0.98}


class Onset:
    """Short, in-memory lookback for consonants cut by a delayed VAD onset."""
    def __init__(self):
        self.recent = deque(maxlen=13)
        self.count = 0
        self.before = None
        self.through = 0

    def push(self, data):
        self.recent.append(data.copy())
        self.count += len(data)

    def mark(self):
        # Reject a burst of stationary wideband noise before muting a reply.
        # Wait for a voiced frame. Keep the unvoiced prefix for recognition.
        block = self.recent[-1]
        spectrum = np.abs(np.fft.rfft(block * np.hanning(len(block))))[3:190] ** 2 + 1e-12
        flatness = np.exp(np.mean(np.log(spectrum))) / np.mean(spectrum)
        if flatness > 0.38:
            return False
        self.before = (self.count, np.concatenate(self.recent))
        return True

    def restore(self, segment, interpreting=False):
        # The VAD queue is popped before asynchronous recognition.
        audio = np.array(segment.samples, dtype=np.float32, copy=True)
        prior = self.through
        self.through = segment.start + len(audio)
        if self.before is None:
            return audio
        end, data = self.before
        self.before = None
        index = len(data) + segment.start - end
        # For translation, retain a little more of a weak unvoiced onset.
        # Never look back across a previously popped segment.
        if interpreting and 0 < index <= len(data):
            return np.concatenate([data[max(0, index - 3200, prior - end + len(data)):index], audio])
        if not 2304 <= index <= len(data):
            return audio
        # Compare the last 64ms to the preceding noise floor. Adding a fixed
        # silence prefix makes isolated letters and gate codes less accurate.
        levels = np.sqrt(np.mean(data[index - 2304:index].reshape(9, 256) ** 2, axis=1))
        active = np.flatnonzero(levels > max(0.002, levels[:4].mean() * 1.7))
        if not len(active) or active[-1] < 6:
            return audio
        prefix = (9 - max(0, active[0] - 1)) * 256
        return np.concatenate([data[index - prefix:index], audio])


class SpeechWindow:
    """The same 32 ms detector loop for live microphone and offline replay.

    Some noise gates send silent frames instead of suspending packets. In
    either case close only a segment whose onset has already been accepted.
    """
    SILENCE_SAMPLES = 11 * 512  # 352 ms, close to the 360 ms packet timeout

    def __init__(self, detector, interpreting=False):
        self.detector = detector
        self.interpreting = interpreting
        self.ending = 'vad'
        self.onset = Onset()
        self.active = False
        self.quiet = 0

    def feed(self, samples):
        self.onset.push(samples)
        self.detector.accept_waveform(samples)
        if not self.active and self.detector.is_speech_detected() and self.onset.mark():
            self.active = True
            self.quiet = 0
            return True
        if self.active and not self.interpreting:
            # Peak, not mean. Any sample above two PCM16 counts breaks the run.
            if np.max(np.abs(samples)) <= 2 / 32768:
                self.quiet += len(samples)
            else:
                self.quiet = 0
        return False

    def take(self, packet_gap=False):
        """Return one accepted utterance with the omitted tail in ms."""
        vad = self.detector
        forced = self.active and (packet_gap or self.quiet >= self.SILENCE_SAMPLES) and vad.empty()
        fallback = False
        if forced:
            if not packet_gap:
                # After sustained digital silence let the model find its own
                # boundary, as if silence continued on the wire. Use at most
                # 1.536 s of zeros, never sleep or replace incoming audio.
                silence = np.zeros(512, dtype=np.float32)
                for _ in range(48):
                    vad.accept_waveform(silence)
                    if not vad.empty():
                        break
            if vad.empty():
                vad.flush()
                fallback = True
        segment = None
        while not vad.empty():
            if self.active:
                pcm = self.onset.restore(vad.front, self.interpreting)
                tail = max(0, self.onset.count - self.onset.through)
                if forced and not packet_gap:
                    # Padding must never promote a short burst to a valid
                    # utterance. On fallback keep at most the received PCM.
                    received = max(0, len(pcm) - max(0, self.onset.through - self.onset.count))
                    speech = max(0, received - max(0, self.quiet - tail))
                    if speech <= 2400:
                        pcm = pcm[:speech]
                        tail += received - speech
                    elif fallback:
                        pcm = pcm[:received]
                self.ending = ('gap' if packet_gap else 'silence') if forced else 'vad'
                segment = pcm, round(1000 * tail / RATE)
            vad.pop()
            self.active = False
            self.quiet = 0
        if forced:
            # Flush enqueues a segment but keeps the recurrent VAD state.
            # Copy and pop it first. Reset both sample clocks together.
            vad.reset()
            self.onset = Onset()
            self.active = False
            self.quiet = 0
        return segment


def resample(samples, src: int, dst: int = RATE):
    data = np.asarray(samples, dtype=np.float32)
    if src == dst:
        return data
    divisor = math.gcd(src, dst)
    return resample_poly(data, dst // divisor, src // divisor).astype(np.float32)


def page_number(number: int) -> str:
    """Read the bounded page index as a Chinese ordinal, e.g. 105 → 一百零五."""
    digits = "零一二三四五六七八九"
    if not 1 <= number <= 160:
        return str(number)
    hundreds, rest = divmod(number, 100)
    tens, ones = divmod(rest, 10)
    words = "一百" if hundreds else ""
    if tens:
        words += (digits[tens] if tens > 1 or hundreds else "") + "十"
    elif hundreds and ones:
        words += "零"
    return words + (digits[ones] if ones else "")


def spoken_reference(text: str) -> str:
    # Only transform the trailing server citation. Keep the original quote,
    # UI page number and OCR warning intact. Avoid a short standalone numeral.
    body, sep, tail = text.rpartition("\n来源《")
    if not sep:
        return text
    ref = re.fullmatch(r"([^《》\r\n]+)》 · 第 (\d{1,3}) 页( · 扫描识别，请核对原件)?", tail)
    if not ref:
        return text
    title = ref[1] if len(ref[1]) <= 12 else "屏幕所列的文档"
    if not body.endswith(("。", "！", "？", "?", "!")):
        body += "。"
    citation = "答案请参考" + title + "的第" + page_number(int(ref[2])) + "页。"
    if ref[3]:
        citation += "本页为扫描识别内容，请核对原件。"
    return body + citation


# Say only an explicitly labelled gate as a letter and then separate digits.
# A code seen in a SKU, a document title or a flight number is not a gate.
_GATE = re.compile(
    r"(?P<lead>登机[口门](?:号)?(?:是|为|[:：])?[ \t]{0,3})?"
    r"(?<![A-Za-z0-9Ａ-Ｚａ-ｚ０-９_./@#\-])"
    r"(?P<letter>[A-Za-zＡ-Ｚａ-ｚ])[ \t]{0,3}(?P<number>[0-9０-９]{1,3})"
    r"(?![A-Za-z0-9Ａ-Ｚａ-ｚ０-９_/零〇一幺二三四五六七八九十百\-]|\.[a-zA-Z0-9])"
    r"(?P<tail>[ \t]{0,3}(?:号[ \t]{0,2})?登机[口门])?"
)
_GATE_DIGITS = str.maketrans("0123456789", "零幺二三四五六七八九")
# Keep the original reading of the authored venue confirmation. With
# Kokoro a pause after the letter in this question can sound like 比.
_VENUE_READBACK = {"B12": "B 十二"}


def spoken_locations(text):
    """Change only the Mandarin playback, never a display, transcript or decision."""
    def spell(m):
        if not m["lead"] and not m["tail"]:
            return m[0]
        letter = unicodedata.normalize("NFKC", m["letter"]).upper()
        number = unicodedata.normalize("NFKC", m["number"])
        known = _VENUE_READBACK.get(letter + number)
        if (known and m["tail"] and not m["lead"] and text[:m.start()].rstrip().endswith("说的是")
                and text[m.end():].lstrip().startswith("吗")):
            return known + m["tail"]
        digits = number.translate(_GATE_DIGITS)
        return (m["lead"] or "") + letter + "，" + digits + (m["tail"] or "")

    text = _GATE.sub(spell, text)
    text = re.sub(r"(?<![a-zA-Z0-9_./\-])T2(?![a-zA-Z0-9_/\-]|\.[A-Za-z0-9])(?:[ \t]*航站楼)?",
                  "二号航站楼", text)
    return re.sub(r"(?<![a-zA-Z0-9_./\-])([0-9]{1,2})F(?![a-zA-Z0-9_/\-]|\.[A-Za-z0-9])", r"\1 层", text)


# Kokoro's lexicon contains individual Latin letters but skips joined retail
# size labels such as XL. Expand only complete uppercase labels for playback.
_SIZE_WORD = re.compile(r"(?<![A-Za-z0-9_.@#\-])(?:[2-9]?X{1,4}[LS])(?![A-Za-z0-9_.@#\-])")


def spoken_sizes(text):
    return _SIZE_WORD.sub(lambda m: " ".join(m[0]), text)


def speech_parts(text: str):
    """Start playing the first phrase while preparing the next one."""
    text = spoken_reference(text)
    text = re.sub(r"[\x00-\x1f*#\x60|]", " ", text).strip()
    text = re.sub(r"\s*[·•|]\s*", "，" if re.search(r"[\u3400-\u9fff]", text) else ", ", text)
    text = re.sub(r"[()（）《》「」【】“”‘’]", " ", text)
    text = re.sub(r"\s+", " ", text)
    chinese = bool(re.search(r"[\u3400-\u9fff]", text))
    budget = 18 if chinese else 40
    parts = re.split(r"(?<=[。！？；!?])\s*|(?<=\.)\s+", text)
    for part in parts:
        part = part.strip()
        # Long first sentences with a natural short introduction (e.g. a
        # clarification) can start while the full question is being prepared.
        while len(part) > budget or (budget == 18 and len(part) > 14 and
                                     any(c in "，,：:" for c in part[2:11])):
            ends = [i + 1 for i, c in enumerate(part[:budget]) if c in "，,、：:" and i >= 2]
            cut = (ends[0] if budget == 18 else ends[-1]) if ends else 0
            if cut < 3:
                cut = part.rfind(" ", 0, budget) + 1
                if cut < budget // 3:
                    cut = budget
                    if part[cut].isascii() and part[cut].isalnum():
                        while cut < len(part) and cut < budget + 12 and part[cut].isascii() and part[cut].isalnum():
                            cut += 1
            if chinese:
                # Keep the letter, digits and gate noun in the same TTS
                # call, even if the normal text budget ends between them.
                for gate in _GATE.finditer(part):
                    if (gate["lead"] or gate["tail"]) and gate.start() < cut < gate.end():
                        cut = gate.end()
                        break
            yield part[:cut].strip()
            budget = 24 if chinese else 74
            part = part[cut:].strip()
        if part:
            yield part
            budget = 24 if chinese else 74


def tts_provider(device):
    # VITS sees a different convolution shape on most new phrases. Don't
    # benchmark cuDNN algorithms on the critical path of each visitor turn.
    # Only use a bundled setting, never a session- or user-supplied path.
    if device == "cuda" and os.getenv("LIVEX_TTS_TUNING") != "0":
        options = Path(__file__).resolve().with_name("tts-cuda.cfg")
        try:
            if (str(options).isascii() and options.is_file()
                    and options.read_bytes().strip() == b"cudnn_conv_algo_search=DEFAULT"):
                return f"cuda:{options}"
        except OSError:
            pass
    return device


def load_tts(root: Path, en: bool, device: str):
    folder = root / ("vits-melo-tts-en" if en else "vits-melo-tts-zh_en")
    files = lambda name: str(folder / name)
    vits = so.OfflineTtsVitsModelConfig(
        model=files("model.onnx"), lexicon=files("lexicon.txt"), tokens=files("tokens.txt"),
    )
    cfg = so.OfflineTtsConfig(
        model=so.OfflineTtsModelConfig(vits=vits, num_threads=3, provider=tts_provider(device)),
        rule_fsts="" if en else ",".join(files(f"{n}.fst") for n in ("phone", "date", "number")),
        max_num_sentences=2,
    )
    if not cfg.validate():
        raise RuntimeError(f"Invalid MeloTTS model: {folder}")
    return so.OfflineTts(cfg)


# SenseVoice reads the complete utterance. The English second pass helps with
# content words, but replacing spatial relations can reverse a travel request.
_RELATIONS = frozenset((
    "TO THROUGH IN ON OF FROM INTO OVER ACROSS AROUND BEHIND TOWARD OUT FOR "
    "PAST BETWEEN AFTER BEFORE UNDER WITH WITHOUT"
).split())


def refine_english(first, second):
    original = re.findall(r"[A-Z]+(?:'[A-Z]+)?", first.upper())
    refined = second.split()
    if len(refined) < max(2, len(first.split()) // 2):
        return first
    if len(original) == len(refined):
        words = [w.upper() for w in refined]
        for i in range(1, len(original) - 1):
            if (original[i] != words[i] and original[i] in _RELATIONS and
                    words[i] in _RELATIONS and original[i - 1] == words[i - 1]
                    and original[i + 1] == words[i + 1]):
                refined[i] = original[i]
    return " ".join(refined)


def load_interpreter_voice(root):
    folder = root / "sherpa-onnx-supertonic-3-tts-int8-2026-05-11"
    if not folder.is_dir():
        return None
    paths = {name: str(folder / (name + ".int8.onnx"))
             for name in ("duration_predictor", "text_encoder", "vector_estimator", "vocoder")}
    spec = so.OfflineTtsSupertonicModelConfig(
        **paths, tts_json=str(folder / "tts.json"), voice_style=str(folder / "voice.bin"),
        unicode_indexer=str(folder / "unicode_indexer.bin"),
    )
    config = so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(
        supertonic=spec, provider="cpu", num_threads=3))
    if not config.validate():
        raise ValueError("Incomplete voice package")
    return so.OfflineTts(config)


class Speech:
    def __init__(self, root: Path):
        self.root = root
        self.device = "cuda" if "+cuda" in so.__version__ else "cpu"
        try:
            self.tts = {lang: load_tts(root, lang == "en", self.device) for lang in ("zh", "en")}
        except RuntimeError:
            if self.device == "cpu":
                raise
            self.device = "cpu"
            self.tts = {lang: load_tts(root, lang == "en", "cpu") for lang in ("zh", "en")}
        self.tts_lock = Lock()
        self.voice_model = None
        self.voice_ids = ["auto"]
        if os.environ.get("LIVEX_VOICE_PACK") == "1" and (root / voice_pack.NAME).is_dir():
            try:
                self.voice_model = voice_pack.load(root, so, self.device)
                self.synthesize("您好。", "zh", voice="mist")
                self.synthesize("Welcome.", "en", voice="mist")
                self.voice_ids.extend(voice_pack.PAIRS)
            except (RuntimeError, OSError, ValueError, AttributeError):
                self.voice_model = None
                print("Optional bilingual voices unavailable", flush=True)
        self.load_recognizers(root)
        try:
            self.interpreter = load_interpreter_voice(root)
        except (RuntimeError, OSError, ValueError, AttributeError):
            print("Optional interpreter voice unavailable", flush=True)

    def load_recognizers(self, root):
        """The same recognizers can be evaluated on CPU without loading any TTS."""
        self.asr_lock = RLock()
        self.context = None
        self.reviewer = None
        self.interpreter = None
        # The 2025-09-09 package is a Cantonese fine-tune, not the multilingual ASR.
        folder = root / "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
        self.asr = so.OfflineRecognizer.from_sense_voice(
            model=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"),
            use_itn=True, language="auto", num_threads=3,
        )
        if os.environ.get("LIVEX_ASR_CONTEXT") != "0" and (root / recognition.MODEL).is_dir():
            try:
                self.context = recognition.ContextDecoder(root)
            except Exception:  # optional native libraries may throw backend-specific errors
                print("Optional contextual recognition unavailable, using SenseVoice", flush=True)
        if self.context and os.getenv("LIVEX_ASR_REVIEW") != "0" and (root / recognition.REVIEW).is_dir():
            try:
                self.reviewer = recognition.IndependentDecoder(root)
            except Exception:
                print("Optional Mandarin review unavailable, using primary and context", flush=True)
        self.english = None
        en = root / "sherpa-onnx-zipformer-small-en-2023-06-26"
        if en.is_dir():
            try:
                self.english = so.OfflineRecognizer.from_transducer(
                    tokens=str(en / "tokens.txt"), num_threads=3,
                    **{k: str(next(en.glob(k + "*.int8.onnx"))) for k in ("encoder", "decoder", "joiner")},
                )
            except (RuntimeError, StopIteration):
                print("English second pass unavailable, using SenseVoice", flush=True)

    def synthesize(self, text, lang="auto", *, voice="auto"):
        if lang == "auto":
            lang = "zh" if re.search(r"[\u3400-\u9fff]", text) else "en"
        key = "en" if lang.startswith("en") else "zh"
        if key == "zh" and lang not in ("ja", "ko"):
            text = spoken_sizes(spoken_locations(text))
            text = text.replace("VIP 贵宾", "贵宾").replace("星巴克臻选 Reserve", "星巴克臻选")
            text = re.sub(r"(?<![A-Za-z0-9_./\-])PUMA(?![A-Za-z0-9_/\-])", "彪马", text).replace("¥", "人民币")
            # The standard lexicon defaults to hái for 还 but has guī huán
            # for 归还. Expand just the compound, never change unrelated 还有.
            text = text.replace("借还柜", "借用与归还柜")
        with self.tts_lock:
            if lang in ("ja", "ko"):
                if self.interpreter is None:
                    raise ValueError("Interpreter voice unavailable")
                cfg = so.GenerationConfig()
                cfg.sid = 6
                cfg.num_steps = 6
                cfg.speed = INTERPRETER_SPEED[lang]
                # The binding returns a copy when reading extra.
                cfg.extra = {"lang": lang, "seed": str(INTERPRETER_SEED)}
                audio = self.interpreter.generate(text, cfg)
            elif voice != "auto":
                if self.voice_model is None or voice not in voice_pack.PAIRS:
                    raise ValueError("Voice unavailable")
                sid = voice_pack.PAIRS[voice][int(key == "en")]
                audio = self.voice_model.generate(text, sid=sid, speed=1.04)
            else:
                audio = self.tts[key].generate(text, sid=0, speed=1.08)
        pcm = resample(audio.samples, audio.sample_rate)
        if pcm.size == 0:
            raise ValueError("TTS did not recognize the supplied text")
        voiced = np.flatnonzero(np.abs(pcm) > 0.006)
        if voiced.size:
            pcm = pcm[max(0, voiced[0] - RATE // 40):voiced[-1] + RATE // 10]
        return np.clip(pcm, -0.95, 0.95)

    def recognize(self, pcm):
        with self.asr_lock:
            stream = self.asr.create_stream()
            stream.accept_waveform(RATE, np.asarray(pcm, dtype=np.float32))
            self.asr.decode_stream(stream)
            result = stream.result
            text = re.sub(r"<\|.*?\|>", "", result.text).strip()
            lang = detect_language(text, self.interpreter is not None)
            # Preserve SenseVoice's inverse normalization of codes and numbers.
            # Use a small English transducer to refine plain English sentences.
            if lang == "en" and self.english and len(text.split()) > 1 and not re.search(r"\d", text):
                en = self.english.create_stream()
                en.accept_waveform(RATE, np.pad(pcm, (800, 1800)))
                self.english.decode_stream(en)
                refined = en.result.text.strip()
                text = refine_english(text, refined)
        return text, lang

    def recognize_visit(self, pcm, places=(), products=()):
        """Decode one visitor turn. Interpretation and SIP retain their own recognizers."""
        ordinary = recognition.glossary(places)
        terms = recognition.glossary((*places, *products)) if products else ordinary
        bias = (*terms, *recognition.CATALOG_TERMS) if products else terms
        with self.asr_lock:
            # Bound the queue, including when a previous secondary pass timed out.
            extra = None
            method = "primary"
            if self.context and RATE // 2 < len(pcm) <= 8 * RATE:
                try:
                    extra = self.context.submit(pcm, bias)
                    if extra is None:
                        method = "busy"
                except Exception:
                    method = "fallback"
            review = None
            if extra and len(pcm) >= RATE and getattr(self, "reviewer", None):
                try:
                    review = self.reviewer.submit(pcm, ())
                except Exception:
                    pass  # keep the primary and any contextual pass
            first, lang = self.recognize(pcm)
            if lang in ("zh", "en") and first and recognition.short_gate(first):
                return first, lang, "gate_review"
            if lang != "zh" or not first:
                return first, lang, method

            def opinions():
                deadline = time.monotonic() + .045
                contextual = extra.result(timeout=.045)
                return contextual, review.result(timeout=max(0, deadline - time.monotonic()))

            if recognition.fragmented_number(first):
                return first, lang, "gate_review"
            codes = list(recognition.CODE.finditer(recognition.compact(first)))
            if codes:
                if len(codes) != 1:
                    return first, lang, method
                try:
                    raw = recognition.raw_gate(self.asr, pcm, first, verify=opinions if review else None)
                    if recognition.gate_conflict(first, raw):
                        return first, lang, "gate_review"
                except Exception:
                    # Preserve the transcript for scoring, but do not route a
                    # spoken identifier when its verification failed.
                    return first, lang, "gate_review"
                context = independent = ""
                if review:
                    try:
                        context, independent = opinions()
                        if recognition.longer_number(first, context, independent):
                            return first, lang, "gate_review"
                    except Exception:
                        method = "fallback"
                if codes[0][1]:
                    # Only a matching code may help with the following question.
                    if extra and not any(form in first for form in recognition.QUESTION_ENDINGS):
                        try:
                            candidate = context or extra.result(timeout=0 if review else .045)
                            checked = recognition.gate_question(first, candidate)
                            if checked != first:
                                return checked, lang, "question"
                        except Exception:
                            method = "fallback"
                    return first, lang, method
                try:
                    checked = recognition.corroborate_gate(first, raw)
                    ordinal = not places and re.match(r"^11\d号?登机[口门]", first)
                    if checked == first and context and independent:
                        if ordinal:
                            unlettered = recognition.ordinal_question(first, raw, context, independent)
                            if unlettered != first:
                                return unlettered, lang, "ordinal"
                        else:
                            checked = recognition.initial_letter(first, raw, context, independent)
                    if checked != first:
                        return checked, lang, "letter"
                except Exception:
                    method = "fallback"
                return first, lang, method
            if extra:
                try:
                    deadline = time.monotonic() + .095
                    candidate = extra.result(timeout=.095)
                    if products and any(item in recognition.compact(first) for item in products):
                        independent = ""
                        if review and (recognition.compact(candidate) != recognition.compact(first)
                                       or re.search(r"[xslm]", first, re.I)):
                            try:
                                independent = review.result(timeout=max(0, deadline - time.monotonic()))
                            except Exception:
                                method = "fallback"
                        apparel = recognition.apparel_review(first, candidate, independent, products)
                        if apparel:
                            return apparel[0], lang, apparel[1]
                        if independent:
                            checked = recognition.measurement_term(first, candidate, independent, products)
                            if checked != first:
                                return checked, lang, "measurement"
                        return first, lang, method
                    checked = recognition.select_noun(first, candidate, ordinary)
                    if checked != first:
                        if recognition.CODE.search(recognition.compact(checked)):
                            try:
                                raw = recognition.raw_gate(self.asr, pcm, checked)
                                conflict = recognition.gate_conflict(checked, raw)
                            except Exception:
                                conflict = True
                            if conflict:
                                return first, lang, "gate_review"
                        return checked, lang, "noun"
                    if products:
                        checked = recognition.catalog_question(first, candidate, products, terms)
                        if checked != first:
                            return checked, lang, "catalog"
                        if recognition.catalog_sounds(first, candidate, products, terms):
                            return first, lang, "homophone"
                    if review and recognition.compact(candidate) != recognition.compact(first):
                        independent = review.result(timeout=max(0, deadline - time.monotonic()))
                        checked = recognition.consensus(first, candidate, independent, public=terms)
                        if checked != first and not any(item in recognition.compact(checked) for item in products):
                            return checked, lang, "consensus"
                except Exception:
                    method = "fallback"
            return first, lang, method

    def early_detector(self):
        # This optional observer never determines the final cut. It runs
        # two 32 ms blocks ahead of the pinned visitor detector below.
        if os.environ.get("LIVEX_EARLY_ASR") == "0":
            return None
        cfg = so.VadModelConfig()
        cfg.sample_rate = RATE
        cfg.num_threads = 1
        vad = cfg.silero_vad
        vad.model = str(self.root / "silero_vad.onnx")
        vad.threshold = 0.50
        vad.min_silence_duration = 0.116
        vad.min_speech_duration = 0.032
        vad.max_speech_duration = 12
        vad.window_size = 512
        if cfg.validate():
            return so.VoiceActivityDetector(cfg, buffer_size_in_seconds=20)

    def detector(self, interpreting=False):
        cfg = so.VadModelConfig()
        cfg.sample_rate = RATE
        cfg.num_threads = 1
        vad = cfg.silero_vad
        vad.model = str(self.root / "silero_vad.onnx")
        vad.threshold = 0.50
        # Only isolated greetings wait for another clause (see Peer).
        vad.min_silence_duration = 0.16 if interpreting else 0.18
        vad.min_speech_duration = 0.032
        vad.max_speech_duration = 12
        vad.window_size = 512
        if not cfg.validate():
            raise RuntimeError("Silero VAD configuration invalid")
        return so.VoiceActivityDetector(cfg, buffer_size_in_seconds=20)


# Short introductory clauses often have a pause longer than the whole
# end-of-turn detector. Wait only for these, not for ordinary questions.
_INTRO = {
    "zh": {"您好", "你好", "请问", "你好请问", "您好请问", "打扰一下", "麻烦您", "不好意思"},
    "ja": {"こんにちは", "すみません", "すいません", "もしもし", "失礼します", "あの", "おはようございます"},
    "ko": {"안녕", "안녕하세요", "안녕하십니까", "실례합니다", "저기요", "죄송합니다", "여보세요"},
}


def introduction(text, language):
    normalized = re.sub(r"[\W_]+", "", text)
    if normalized in _INTRO.get(language, ()):
        return True
    # Keep the original words; a short, imperfectly recognized salutation
    # still needs time for a following question in the same language.
    if language == "ko":
        # A short repeated syllable group is common in partial Korean ASR
        # results. Use this form only to detect the pause. Keep the actual
        # transcript intact, including spaces and any repeated words.
        if len(normalized) <= 10:
            compact = re.sub(r"([가-힣]{1,3})\1+", r"\1", normalized)
            if compact in _INTRO["ko"]:
                return True
        return bool(re.fullmatch(r"(?:안녕|실례|죄송)[가-힣]{1,4}", normalized))
    if language == "ja":
        return bool(re.fullmatch(r"(?:すみ|すい|済み)ま[せし]ん?", normalized))
    return False


def detect_language(text, interpreter=False):
    """Route only supported scripts. Short utterance language tags can be unreliable."""
    if re.search(r"[\u0400-\u04ff]", text):
        return "other"
    if re.search(r"[\u3040-\u30ff]", text):
        return "ja" if interpreter and not re.search(r"[\uac00-\ud7af]", text) else "other"
    if re.search(r"[\uac00-\ud7af]", text):
        return "ko" if interpreter else "other"
    if re.search(r"[\u3400-\u9fff]", text):
        return "zh"
    if re.search("[a-zＡ-Ｚａ-ｚ]", text, re.I):
        return "en"
    return "other"


if __name__ == "__main__":
    import soundfile as sf
    speech = Speech(Path("models").resolve())
    speech.detector()
    for lang, text in [("zh", "请问咖啡店在哪里？"), ("en", "Where is the coffee shop?")]:
        t = time.monotonic()
        pcm = speech.synthesize(text, lang)
        a = time.monotonic()
        result = speech.recognize(pcm)
        print(lang, len(pcm) / RATE, "TTS", round(a - t, 3), "ASR", round(time.monotonic() - a, 3), result)
        sf.write(f"test-{lang}.wav", pcm, RATE)
