"""Deterministic regressions for English refinement and spoken PDF references."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'media'))
from speech import page_number, refine_english, spoken_reference, detect_language
from relay import relay_sdp


class SpeechRules(unittest.TestCase):
    def test_spoken_grade_requires_literal_agreement(self):
        from recognition import apparel_review, catalog_sounds, glossary, sound_options
        shop = ("云杉夹克",)

        def review(a, b, c):
            return apparel_review(a, b, c, shop)

        a = "请查云杉夹克L码的衣长。"
        b = "请查云杉夹克 M 码的衣长"
        self.assertEqual(review(a, b, a), (a, "size_review"))
        self.assertEqual(review(a, a, b), (a, "size_review"))
        self.assertEqual(review(a, b, b), (a, "size_review"))
        split = "请查云杉夹克2，XL码的库存。"
        question = "请查云杉夹克二 X L 码的库存"
        self.assertEqual(review(split, question, question), (split.replace("，", ""), "measurement"))
        for other in ("", question.replace("二", "三"), question.replace("二", ""),
                      question.replace("请查", "不查"), question.replace("夹克", "衬衫"),
                      question.replace("库存", "衣长")):
            self.assertEqual(review(split, other, question), (split, "size_review"))
        for word in ("自", "式", "耳", "衫"):
            bad = split.replace("2，", word)
            self.assertEqual(review(bad, question, question), (bad, "size_review"))
        original = "请查云杉夹克3XL的衣掌。"
        corrected = "请查云杉夹克3XL的衣长。"
        evidence = "请查云杉夹克三 xl 的衣长"
        self.assertEqual(review(original, corrected, evidence), (corrected, "measurement"))
        for unrelated in ("胸围", "肩宽", "体长", "衣着", "衣服", "付款"):
            self.assertIsNone(review(original.replace("衣掌", unrelated), corrected, evidence))
        self.assertIsNone(review("不要" + original, "不要" + corrected, "不要" + evidence))
        spoken = "请查云山夹克3XL的衣长。"
        vocabulary = glossary(shop)
        self.assertTrue(catalog_sounds(spoken, evidence, shop, vocabulary))
        self.assertEqual(sound_options(spoken, shop, vocabulary)[2], list(shop))
        for other in (evidence.replace("三", "二"), evidence.replace("衣长", "胸宽"), "别" + evidence):
            self.assertFalse(catalog_sounds(spoken, other, shop, vocabulary))

    def test_complete_measurement_requests_only(self):
        from recognition import apparel_review
        name = "梧桐风衣"
        for lead in ("我想查询", "想查", "我想查", "请查一下", "帮我看一下", "查一下"):
            original = lead + name + "2XL的平铺胸款。"
            witness = lead + name + "二 xl 的平铺胸宽"
            proof = lead + name + "二 XL 的平铺胸款"
            def check(a, b, c):
                return apparel_review(a, b, c, (name,))
            self.assertEqual(check(original, witness, proof), (original.replace("款", "宽"), "measurement"))
            for bad in ("", "不" + witness, witness.replace("胸宽", "肩宽"), witness.replace("风衣", "大衣")):
                self.assertIsNone(check(original, bad, proof))
            for action in ("不", "取消", "付款", "换货", "购买", "不要"):
                self.assertIsNone(check(action + original, action + witness, action + proof))
            for fragment in ("SXL", "s X L", "SXS"):
                broken = original.replace("2XL", fragment)
                self.assertEqual(check(broken, witness, proof), (broken, "size_review"))

    def test_cuda_provider_is_local_and_optional(self):
        import os
        from unittest.mock import patch
        from speech import tts_provider
        self.assertEqual(tts_provider("cpu"), "cpu")
        with patch.dict(os.environ, LIVEX_TTS_TUNING="1"):
            options = str(Path(__file__).resolve().parents[1] / "media" / "tts-cuda.cfg")
            self.assertEqual(tts_provider("cuda"), "cuda:" + options if options.isascii() else "cuda")
            with patch.object(Path, "is_file", return_value=False):
                self.assertEqual(tts_provider("cuda"), "cuda")
            with patch.object(Path, "read_bytes", return_value=b"unexpected"):
                self.assertEqual(tts_provider("cuda"), "cuda")
            with patch.object(Path, "read_bytes", side_effect=PermissionError()):
                self.assertEqual(tts_provider("cuda"), "cuda")
        with patch.dict(os.environ, LIVEX_TTS_TUNING="0"):
            self.assertEqual(tts_provider("cuda"), "cuda")

    def test_public_measurement_homophones_and_size_playback(self):
        from recognition import measurement_term
        from speech import spoken_sizes
        name = "轻便运动外套"
        a, b = name + "M码的胸款。", name + "M码的胸宽。"
        self.assertEqual(measurement_term(a, b, b, (name,)), b)
        for first, second, third, products in (
            (a, b, a, (name,)), (a, b.replace("M", "L"), b.replace("M", "L"), (name,)),
            ("不要查" + a, "不要查" + b, "不要查" + b, (name,)),
            (a.replace("胸款", "胸围"), b, b, (name,)),
            (a, b, b, ("连帽防风外套",)), (a, b, b, (name, "运动外套")),
        ):
            self.assertEqual(measurement_term(first, second, third, products), first)
        self.assertEqual(spoken_sizes("尺码 2XL / XL / XS"), "尺码 2 X L / X L / X S")
        self.assertEqual(spoken_sizes("款号 JST56-XL 与 ABCXL，XL2。"), "款号 JST56-XL 与 ABCXL，XL2。")

    def test_optional_asr_failure_and_session_scope(self):
        from concurrent.futures import Future, ThreadPoolExecutor
        from threading import Event, BoundedSemaphore, RLock
        from types import SimpleNamespace
        from unittest.mock import patch
        import numpy as np
        from speech import Speech
        from recognition import ContextDecoder
        pcm = np.zeros(24000, dtype="float32")
        app = Speech.__new__(Speech)
        app.asr_lock = RLock()
        app.asr, app.context = None, None
        app.recognize = lambda _: ("去海棠会议听", "zh")
        visit = lambda *names: app.recognize_visit(pcm, names)
        primary = ("去海棠会议听", "zh")
        self.assertEqual(visit()[:2], primary)
        seen = []

        def respond(_, terms):
            seen.append(terms)
            f = Future()
            f.set_result("去海棠会议厅")
            return f

        app.context = SimpleNamespace(submit=respond)
        self.assertEqual(visit("海棠会议厅"), ("去海棠会议厅", "zh", "noun"))
        self.assertEqual(visit("山茶展览馆")[:2], primary)
        self.assertNotIn("海棠会议厅", seen[-1])
        self.assertNotIn("山茶展览馆", seen[0])
        failed = Future()
        failed.set_exception(OSError("no runtime"))
        app.context.submit = lambda *_: failed
        self.assertEqual(visit(), (*primary, "fallback"))
        app.context.submit = lambda *_: 1 / 0
        self.assertEqual(visit(), (*primary, "fallback"))
        # Leave a real worker blocked through the bounded wait. A second
        # session must not queue behind it or receive the delayed correction.
        release = Event()
        ctx = app.context = ContextDecoder.__new__(ContextDecoder)
        ctx.free = BoundedSemaphore(1)
        ctx.decode = lambda *_: release.wait(5) and "去海棠会议厅"
        with ThreadPoolExecutor(1) as pool:
            ctx.worker = pool
            try:
                self.assertEqual(visit("海棠会议厅"), (*primary, "fallback"))
                self.assertEqual(visit("山茶展览馆"), (*primary, "busy"))
            finally:
                release.set()
        self.assertEqual(visit(), (*primary, "busy"))  # pool is closed
        app.context = None
        with patch("recognition.raw_gate", side_effect=RuntimeError) as raw:
            for text, lang in [("12登机口", "zh"), ("gate 12", "en"), ("B12登机口", "zh")]:
                app.recognize = lambda _: (text, lang)
                result = visit()
                self.assertEqual(result[:2], (text, lang))
                self.assertEqual(result[2], "gate_review" if lang == "zh" else "primary")
            self.assertEqual(raw.call_count, 2)
        # Even when normalization emitted an explicit letter, a longer
        # acoustic reading must block direct delivery without rewriting it.
        app.recognize = lambda _: ("K17号登机口在哪边？", "zh")
        for value, expected in [
            ("k 十七号登机口在哪边", "primary"),
            ("k 一百一十七号登机口在哪边", "gate_review"),
            ("k 百一十七号登机口在哪边", "gate_review"),
            ("k 七号登机口在哪边", "gate_review"),
            ("q 十七号登机口在哪边", "gate_review"),
            ("", "gate_review"),
        ]:
            with patch("recognition.raw_gate", return_value=value):
                self.assertEqual(visit(), ("K17号登机口在哪边？", "zh", expected))

    def test_short_gate_requires_separate_letter_or_edit(self):
        from recognition import short_gate
        from speech import Speech
        from threading import RLock
        import numpy as np
        pcm = np.zeros(24000, dtype="float32")
        app = Speech.__new__(Speech)
        app.context = None
        app.asr_lock = RLock()
        for line in ("B2。", "B二", "Ｇ，３。", "P-8 号登机口", "请带我去 B2登机口。", "C六号登机门在几楼"):
            lang = detect_language(line)
            app.recognize = lambda _: (line, lang)
            self.assertTrue(short_gate(line), line)
            self.assertEqual(app.recognize_visit(pcm), (line, lang, "gate_review"))
        for line in ("B", "二号登机口", "C三十号登机口", "B112", "B22登机口", "A5登机口", "H6",
                     "B2层停车场", "T2航站楼", "AB2登机口", "云杉B2号跑鞋", "不要去B2登机口",
                     "B2还是C3登机口", "我想查一下P4相机的库存", "充电口在B区"):
            self.assertFalse(short_gate(line), line)

    def test_gate_tail_preserves_all_digits(self):
        from recognition import fragmented_number
        from speech import Speech
        from threading import RLock
        import numpy as np
        app = Speech.__new__(Speech)
        app.context, app.asr_lock = None, RLock()
        pcm = np.zeros(24000, dtype="float32")
        for line in ("B2日登机口在哪儿？", "Ｂ二 耳登机口在哪？", "C26丝号登机门", "G-32 您登机口"):
            self.assertTrue(fragmented_number(line), line)
            app.recognize = lambda _: (line, "zh")
            self.assertEqual(app.recognize_visit(pcm), (line, "zh", "gate_review"))
        for line in ("B十二号登机门", "B 12 登机口", "B12 号 登机口", "C23的登机口", "T2航站楼登机口",
                     "B十二三登机口", "B12 三号登机口", "B12 到登机口有多远？", "B12登机口附近的咖啡店", "看下B12款的价格"):
            self.assertFalse(fragmented_number(line), line)

    def test_gate_joined_vowel_needs_audible_break(self):
        from threading import RLock
        from types import SimpleNamespace
        from unittest.mock import Mock
        import numpy as np
        from speech import Speech
        app = Speech.__new__(Speech)
        app.asr, app.asr_lock, app.context = Mock(), RLock(), None
        stream = app.asr.create_stream.return_value

        def check(letter="D", heard="d", number="一七", silence=0, shift=28,
                  gain=.1, missing=False, refuse=False):
            # Raw tokens from a model that can return separate space tokens.
            # aligned() adds six 10ms frames before this signal.
            txt = ("别去" if refuse else "") + letter + "17号登机口"
            app.recognize = lambda _: (txt, "zh")
            pieces = [" " + heard, " ", *number, "号", "登", "机", "口"]
            times = [.12, .30] + [.48 + .12*i for i in range(len(pieces)-2)]
            stream.result = SimpleNamespace(text="".join(pieces), tokens=pieces,
                                            timestamps=[] if missing else times)
            pcm = np.full(30000, gain, dtype=np.float32)
            pcm[shift*160:(shift+silence)*160] *= .02
            result = app.recognize_visit(pcm)
            self.assertEqual(result[:2], (txt, "zh"))
            return result[2]

        for options in ({}, {"silence": 4}, {"silence": 12, "shift": 60},
                        {"silence": 10, "shift": 31},
                        {"silence": 10, "shift": 31, "number": "幺七"},
                        {"silence": 10, "shift": 31, "number": "一七", "letter": "P", "heard": "p"},
                        {"missing": True, "silence": 10}, {"heard": "第"},
                        {"letter": "P", "heard": "p", "gain": .02}):
            self.assertEqual(check(**options), "gate_review", options)
        for options in ({"silence": 10}, {"silence": 10, "gain": .02}, {"number": "幺七"},
                        {"number": "十七"}, {"letter": "A", "heard": "a"}, {"refuse": True}):
            self.assertEqual(check(**options), "primary", options)

    def test_gate_missing_digits_and_spurious_homophones(self):
        from recognition import gate_conflict, longer_number, fragmented_number, literal_yao
        short, raw = "到G17登机门。", "到 g 幺七登机门"
        self.assertTrue(literal_yao(short, raw, "到G 幺七登机门。", raw))
        self.assertFalse(literal_yao("到G18登机门", raw, raw, raw))
        for other in ["到g一七登机门", "去g幺七登机门", "到g幺幺七登机门", "到gl幺七登机门",
                      "不到g幺七登机门", "到g幺七登机门还是", "g幺七登机门", ""]:
            self.assertFalse(literal_yao(short, raw, raw, other), other)
            self.assertFalse(literal_yao(short, raw, other, raw), other)
        self.assertTrue(gate_conflict("17登机门", "一一七登机门"))
        self.assertTrue(gate_conflict("17登机门", "E 七登机门"))
        self.assertFalse(gate_conflict("117登机门", "G 十七登机门"))  # ordinal, still no letter
        self.assertTrue(longer_number(short, "到 G 一一七登机门", "到g 幺幺七登机门"))
        self.assertFalse(longer_number(short, raw, "到g 幺幺七登机门"))
        for text in ("我去G时七登机门", "我要去C要17号登机口", "去鼻市七登机口"):
            self.assertTrue(fragmented_number(text), text)
        for text in (short, "D17登机口", "这里是二号登机口", "帮我查G17登机口附近的商店",
                     "告诉我G十七登机门怎么走", "我想买G时七号商品", "我只要17号登机口"):
            self.assertFalse(fragmented_number(text), text)

    def test_gate_late_pause_is_not_a_digit_boundary_guarantee(self):
        from recognition import _letter_pause
        from types import SimpleNamespace
        import numpy as np
        text = "到g幺三号登机门"
        result = SimpleNamespace(tokens=list(text), timestamps=[.06,.48,.84,.96,1.2,1.4,1.6,1.8])
        for start, expected in [(60, "early"), (69, "late"), (93, None)]:
            signal = np.full(32000, .08, dtype=np.float32)
            signal[start*160:(start+10)*160] *= .03
            self.assertEqual(_letter_pause(result, signal, text, 2), expected)

    def test_gate_verification_covers_noun_repair_and_accessibility(self):
        from concurrent.futures import Future
        from threading import RLock
        from types import SimpleNamespace
        from unittest.mock import patch
        import numpy as np
        from speech import Speech
        from recognition import gate_conflict
        for text, raw, expected in [
            ("不要走楼梯，去K17登机口", "不要走楼梯去k一百一十七登机口", True),
            ("不要走楼梯，去K17登机口", "不要走楼梯去k十七登机口", False),
            ("去D17登机口，走电梯还是楼梯", "去y十七登机口走电梯还是楼梯", True),
            ("去D17登机口，走电梯还是楼梯", "去d十七登机口走电梯还是楼梯", False),
        ]:
            self.assertEqual(gate_conflict(text, raw), expected)
        app = Speech.__new__(Speech)
        app.asr, app.asr_lock = None, RLock()
        app.recognize = lambda _: ("D17灯机口在哪？", "zh")
        ok = Future()
        ok.set_result("D17登机口在哪？")
        app.context = SimpleNamespace(submit=lambda *_: ok)
        with patch("recognition.raw_gate", side_effect=OSError):
            self.assertEqual(app.recognize_visit(np.zeros(24000, dtype="float32")),
                             ("D17灯机口在哪？", "zh", "gate_review"))

    def test_gate_initial_needs_three_explicit_matching_decodes(self):
        from recognition import initial_letter
        text = "比12号登机口还有多远？"
        heard = ("b 幺二号登机口还有多远", "B 一二号登机口还有多远？", "b 十二号登机口还有多远")
        self.assertEqual(initial_letter(text, *heard), "B12号登机口还有多远？")
        self.assertEqual(initial_letter("第24登机门在哪儿？", *(["D 二十四登机门在哪儿"] * 3)), "D24登机门在哪儿？")
        for other in ["比12号登机口还有多远", "12号登机口还有多远", "B112号登机口还有多远",
                      "D十二号登机口还有多远", "B十二号登机口怎么走", "别去B12号登机口", ""]:
            for index in range(3):
                codes = list(heard)
                codes[index] = other
                self.assertEqual(initial_letter(text, *codes), text)
        for first in ["A12", "12", "112", "比112", "B12", "比，12", "不12", "去比12", "比12还是C12", "第12"]:
            q = first + "号登机口还有多远？"
            self.assertEqual(initial_letter(q, *heard), q)

    def test_read_only_catalogue_alignment(self):
        from recognition import catalog_question, glossary
        name, spoken = "青石马克杯", "清蚀马克杯"
        for suffix in ("的库存。", "价格？", "多少钱", "有货吗", "有库存吗"):
            a, b = "请查" + spoken + suffix, "警察" + name + suffix
            expected = "请查" + name + suffix
            def checked(first, second, products=(name,)):
                return catalog_question(first, second, products, glossary(products))
            self.assertEqual(checked(a, b), expected)
            self.assertEqual(checked(a, b, ()), a)
            for other in (spoken, "清石马克杯", "青实马克杯"):
                self.assertEqual(checked(a, b, (name, other)), a)
            alternatives = ["请查" + spoken + "订单", "跑鞋" + a, "去" + a, a + "还是别的", "A" + a,
                            a.replace("清蚀", "红色"), "请查清，蚀马克杯" + suffix]
            for instruction in ("不要", "禁止", "不买", "支付", "验证码", "暂停", "退订", "确认", "下单",
                                "付款", "取货", "预订", "预约", "登录", "付款码", "B12登机口", "致电", "导航"):
                alternatives.extend((instruction + a, a + instruction))
            for alternative in alternatives:
                self.assertEqual(checked(alternative, b), alternative)
                self.assertEqual(checked(a, alternative.replace(spoken, name)), a)
            for other in ("取货", "库存不对", "现在", "订单"):
                self.assertEqual(checked(a, b.replace(suffix, other)), a)
        a = "帮我查清石马克杯的价格。"
        self.assertEqual(checked(a, "帮我查青石马克杯的库存。"), a)
        self.assertEqual(checked(a, "帮我查青石马克杯的价格。"), "帮我查青石马克杯的价格。")

    def test_restricted_catalogue_decoding(self):
        from concurrent.futures import Future
        from threading import RLock
        from types import SimpleNamespace
        import numpy as np
        from speech import Speech
        pcm = np.zeros(24000, dtype="float32")
        app = Speech.__new__(Speech)
        app.asr_lock = RLock()
        app.asr = None
        name = "月升落地灯"
        def decoder(_, terms):
            f = Future()
            f.set_result(other)
            return f
        app.context = SimpleNamespace(submit=decoder)
        app.reviewer = None
        app.recognize = lambda _: (first, "zh")
        first, other = "警查月生落地灯的库存。", "请查月升落地灯的库存。"
        visit = lambda *items: app.recognize_visit(pcm, (), items)
        self.assertEqual(visit(name), ("警查月升落地灯的库存。", "zh", "catalog"))
        self.assertEqual(visit()[0], first)
        self.assertEqual(visit("清泉陶瓷杯")[0], first)
        # Even a third, matching hypothesis must not break a catalogue tie.
        app.reviewer = app.context
        self.assertEqual(visit(name, "月生落地灯")[0], first)
        self.assertEqual(visit(name, "月声落地灯")[0], first)
        for first, other in [("取消月生落地灯", "取消月升落地灯"),
                             ("买月生落地灯", "买月升落地灯"),
                             ("请查月生落地灯的库存", "请查月升落地灯的库存")]:
            self.assertEqual(visit(name, "月声落地灯")[0], first)
        app.recognize = lambda _: (first, "en")
        self.assertEqual(visit(name)[0], first)

    def test_homophones_are_scoped_queries_only(self):
        from recognition import catalog_sounds, sound_options, glossary
        names = ("云杉靠垫", "云山靠垫", "暖阳咖啡壶")
        terms = glossary(names)
        ask = "请查云山靠店的价格。"
        other = "警查云山靠垫的价格。"
        self.assertTrue(catalog_sounds(ask, other, names, terms))
        self.assertEqual(sound_options(ask, names, terms), ("云山靠店", "价格", sorted(names[:2])))
        for query in ["查一下暖洋咖啡壶的库存。", "暖洋咖啡壶还有库存吗？", "请问暖洋咖啡壶多少钱呢？"]:
            self.assertTrue(catalog_sounds(query, query.replace("暖洋", "暖阳"), names, terms))
        for danger in ("去B12", "想买", "确认", "别", "不想", "不要", "不要帮我", "取消", "退货", "同意",
                       "支付", "我同意", "密码", "扫码", "一", "第二件", "发到手机", "试穿", "查查"):
            for invalid in (danger + ask, ask + danger, ask.replace("云", danger)):
                self.assertFalse(catalog_sounds(invalid, other, names, terms), invalid)
                self.assertFalse(catalog_sounds(ask, invalid, names, terms), invalid)
        for bad in (other.replace("价格", "库存"), other.replace("山", "木"), "云山靠垫", "", "扫码"):
            self.assertFalse(catalog_sounds(ask, bad, names, terms))
        self.assertFalse(catalog_sounds(ask, other, (), terms))
        self.assertFalse(catalog_sounds(ask, other, names, glossary(())))
        self.assertFalse(sound_options(other, names, terms))
        self.assertIsNone(sound_options("查暖洋咖啡壶的价格。", names, glossary((*names, "暖羊咖啡壶"))))
        extra = names + ("云衫靠垫", "云珊靠垫")
        self.assertIsNone(sound_options(ask, extra, glossary(extra)))

    def test_sound_prompt_preserves_primary(self):
        from concurrent.futures import Future
        from threading import RLock
        from types import SimpleNamespace
        from speech import Speech
        import numpy as np
        names = ("云杉靠垫", "云山靠垫")
        pcm = np.zeros(30000, dtype="float32")
        app = Speech.__new__(Speech)
        app.asr_lock = RLock()
        heard = "查一下云山靠店的价格。"
        app.recognize = lambda _: (heard, "zh")
        app.reviewer = None
        other = Future()
        other.set_result("查一下云山靠垫的价格。")
        app.context = SimpleNamespace(submit=lambda *_:other)
        self.assertEqual(app.recognize_visit(pcm, (), names), (heard, "zh", "homophone"))
        self.assertEqual(app.recognize_visit(pcm), (heard, "zh", "primary"))
        app.context = None
        self.assertEqual(app.recognize_visit(pcm, (), names), (heard, "zh", "primary"))

    def test_independent_review_requires_agreement(self):
        from recognition import consensus
        a = "清晨，海风穿过树稍。"
        b = "清晨海风穿过树梢"
        self.assertEqual(consensus(a, b, b), "清晨，海风穿过树梢。")
        for other in ("", "清晨的海风穿过树梢", "清晨海风飞过树梢", a):
            self.assertEqual(consensus(a, b, other), a)
        for suffix in ("密码", "不要", "不", "登机口", "确认", "同意", "短信", "订单", "预约",
                       "A12", "拒绝", "退款", "拍照", "删除", "验证码", "相机", "手机号", "关闭"):
            self.assertEqual(consensus(a+suffix, b+suffix, b+suffix), a+suffix)
        for old, new in [("一", "衣"), ("两", "俩"), ("没", "梅"), ("不", "布"),
                         ("左", "昨"), ("里", "李"), ("棚", "梢")]:
            original, proposed = a.replace("稍", old), b.replace("梢", new)
            self.assertEqual(consensus(original, proposed, proposed), original)

    def test_bounded_interior_word_without_rewriting_the_turn(self):
        from recognition import consensus
        base = "清晨山锋笼罩着薄雾。"
        left, right = "清晨山峰笼罩着薄雾", "清晨山峰笼罩着迷雾"
        self.assertEqual(consensus(base, left, right), "清晨山峰笼罩着薄雾。")
        self.assertEqual(consensus(base, left, right, public=("山峰",)), base)
        for other in ("清晨海峰笼罩着薄雾", "清晨山风笼罩着薄雾", "清晨山峰笼罩着山峰笼", "请问清晨山峰笼罩着薄雾"):
            self.assertEqual(consensus(base, left, other), base)
        for sensitive in ("取消", "转账", "航班", "十一", "两", "王先生的号码", "开机", "登录", "英文B", "地址", "价格", "支付"):
            self.assertEqual(consensus(sensitive+base, sensitive+left, sensitive+right), sensitive+base)
        for changed in ("清晨山锋，笼罩着薄雾。", "清晨山缝笼罩着薄雾，山缝笼罩。"):
            self.assertEqual(consensus(changed, left, right), changed)
        self.assertEqual(consensus(base, "清晨山谷笼罩着薄雾", "清晨山谷笼罩着迷雾"), base)

    def test_surrounded_single_change(self):
        from recognition import consensus
        before, after = "清晨的胡面很平静。", "清晨的湖面很平静。"
        self.assertEqual(consensus(before, after, after), after)
        # A non-homophone needs the full sentence and two adjacent anchors
        # on each side of the edit, without punctuation breaking the span.
        before, after = "昨天，清晨海面吹来云层。", "昨天清晨海风吹来云层"
        self.assertEqual(consensus(before, after, after), "昨天，清晨海风吹来云层。")
        self.assertEqual(consensus(before, after, before), before)
        self.assertEqual(consensus(before, after, after + "了"), before)
        for protected in ("海风吹来", "海面吹来"):
            self.assertEqual(consensus(before, after, after, public=(protected,)), before)
        for first, proposed in [
            ("海面，吹来一阵风", "海风吹来一阵风"),
            ("清晨海面，吹来云层", "清晨海风吹来云层"),
            ("今天的清晨海面", "今天的清晨海风"),
            ("海面吹来云层", "海风吹来云层"),
            ("昨天海面吹来云彩", "昨天海风吹来云层"),
            ("这里马上去公园", "这里马上看公园"),
            ("暂时禁止开放", "暂时允许开放"),
            ("暂时同意转账", "暂时同意转款"),
        ]:
            self.assertEqual(consensus(first, proposed, proposed), first, first)
        for prefix in ("不", "没", "停止", "密码", "预约", "转账", "取消", "十二", "5", "X",
                       "登机口", "发票", "会员", "路线", "库存", "语音", "胸宽", "查", "相机", "付款", "姓名",
                       "带路", "开户", "加购", "听译", "门票", "停", "呼叫", "余额", "解锁", "转人工"):
            self.assertEqual(consensus(prefix+before, prefix+after, prefix+after), prefix+before, prefix)

    def test_independent_review_is_optional(self):
        from concurrent.futures import Future
        from threading import RLock
        from types import SimpleNamespace
        import numpy as np
        from speech import Speech
        pcm = np.zeros(24000, dtype="float32")
        app = Speech.__new__(Speech)
        app.asr_lock = RLock()
        app.recognize = lambda _: ("清晨海风穿过树稍", "zh")
        good = Future()
        good.set_result("清晨海风穿过树梢")
        app.context = SimpleNamespace(submit=lambda *_: good)
        seen = []
        app.reviewer = SimpleNamespace(submit=lambda _, terms: seen.append(terms) or good)
        self.assertEqual(app.recognize_visit(pcm, ["龙泉火车站"]), ("清晨海风穿过树梢", "zh", "consensus"))
        self.assertEqual(seen, [()])
        for submit in (lambda *_: None, lambda *_: 1/0, lambda *_: Future()):
            app.reviewer.submit = submit
            self.assertEqual(app.recognize_visit(pcm)[:2], app.recognize(None))

    def test_labelled_gate_pronunciation(self):
        from speech import spoken_locations, speech_parts
        digits = "零幺二三四五六七八九"
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            for code in ("0", "1", "2", "07", "12", "39", "50", "101", "007", "999"):
                want = letter + "，" + "".join(digits[int(x)] for x in code)
                self.assertEqual(spoken_locations(f"{letter}{code}登机口"), want + "登机口")
                self.assertEqual(spoken_locations(f"登机门为 {letter.lower()} {code}。"), "登机门为 " + want + "。")
                self.assertEqual(spoken_locations(f"{letter}{code} 号登机口"), want + " 号登机口")
        self.assertEqual(spoken_locations("去Ｂ０７登机口，登机口：C02。"), "去B，零七登机口，登机口：C，零二。")
        self.assertEqual(spoken_locations("T2 航站楼的2F。"), "二号航站楼的2 层。")
        confirm = list(speech_parts("请确认，您说的是 B12 登机口吗？请先说字母，停一下，再说完整号码。"))
        self.assertIn("您说的是 B12 登机口吗？", confirm)
        self.assertEqual(spoken_locations(confirm[1]), "您说的是 B 十二 登机口吗？")
        self.assertEqual(spoken_locations("您说的是Ｂ１２登机口吗？"), "您说的是B 十二登机口吗？")
        self.assertEqual(spoken_locations("您说的是 B012 登机口吗？"), "您说的是 B，零幺二 登机口吗？")
        self.assertEqual(spoken_locations("您说的是 C12 登机口吗？"), "您说的是 C，幺二 登机口吗？")
        self.assertEqual(spoken_locations("您说的是 B12 号商品吗？"), "您说的是 B12 号商品吗？")
        for line in ("SKU-B12", "AB12 登机口", "登机口 B1234", "T2-GUIDE", "T20", "AB2F", "PUMA-B12",
                     "B12.pdf", "MU123 登机口", "B12.5 登机口", "B12A 登机口", "登机门 B12A",
                     "登机口 B12-X", "登机口B12三", "A_2F", "B12", "来源《B12》 · 第 4 页"):
            self.assertEqual(spoken_locations(line), line)
        for label in ("B12 登机口", "C 007号登机门", "登机口：D21"):
            for count in range(4, 27):
                parts = list(speech_parts("请" * count + label + "旁边有咖啡店。"))
                self.assertTrue(any(label in p for p in parts), (label, count, parts))

    def test_acoustic_consensus(self):
        from recognition import select_noun, glossary
        terms = glossary(["海棠会议厅"])
        refine = lambda a, b: select_noun(a, b, terms)
        self.assertEqual(refine("去海棠会议听。", "去海棠会议厅"), "去海棠会议厅。")
        self.assertEqual(refine("去卫宾休息室。", "去贵宾休息室！"), "去贵宾休息室。")
        self.assertEqual(refine("雨伞件还贵的口令？", "雨伞借还柜的口令"), "雨伞借还柜的口令？")
        for a, b in [
            ("这把雨伞真的很贵", "这把雨伞借还柜"), ("这件衣服贵不贵", "这是雨伞借还柜"),
            ("我不同意预约", "我想去休息室"), ("我要去贵宾休息室", "我要去贵宾候车室"),
            ("我不去卫宾休息室", "我要去贵宾休息室"), ("去卫宾休息室42", "去贵宾休息室43"),
            ("我的手机号13900000000", "我的号码13900000000"), ("退还给我", "借还柜"),
            ("去卫宾休息室", ""), ("去B十二登机口", "去C十二登机口"),
        ]:
            self.assertEqual(refine(a, b), a)
        self.assertNotIn("海棠会议厅", glossary([]))
        actual = glossary(["月影落地灯", "月映落地灯"])
        self.assertEqual(select_noun("月影落地灯有货吗", "月映落地灯有货吗", actual), "月影落地灯有货吗")
        self.assertEqual(select_noun("月应落地灯在哪", "月映落地灯在哪", actual), "月映落地灯在哪")
        for name in ["同意支付", "确认退款", "B12", "十二号", "🌳", "甲/乙", " ".join("测试地区")]:
            self.assertNotIn(name, glossary([name]))

    def test_gate_ordinal_is_a_complete_unlettered_reading(self):
        from recognition import ordinal_question
        first = "117号登机口在几层？"
        last = "号登机口在几层"
        context = "第十七" + last + "？"
        self.assertEqual(ordinal_question(first, "d 十七"+last, context, "一十七"+last), context)
        self.assertEqual(ordinal_question(first, "一十七"+last, context, "十七"+last), context)
        for other in ("一一七", "一百一十七", "幺幺七", "十六", "七", "十", "D 一七", "C 十七",
                      "不去十七", "一十、七", "十七还是十七", "一百十七", "17", "十七号"):
            self.assertEqual(ordinal_question(first, "D 十七"+last, context, other+last), first)
        for alt in ("D十七"+last, "一十七"+last+"还是", "一一七"+last, "第十七登机门怎么走", ""):
            self.assertEqual(ordinal_question(first, "D 十七"+last, alt, "D十七"+last), first)
        for question in ("A"+first, "不去"+first, "11 7"+last, "118"+last, "117"+last+"还是", "１１７"+last):
            self.assertEqual(ordinal_question(question, "一十七"+last, context, "一十七"+last), question)

    def test_gate_question_keeps_codes(self):
        from recognition import gate_question, corroborate_gate
        text = "C36登机口载记楼。"
        self.assertEqual(gate_question(text, "C三十六登机口在几楼？"), "C36登机口在几楼。")
        for other in ["G36登机口在几楼", "C37登机口在几楼", "36登机口在几楼",
                      "C三十六登机口在哪里", "C36登机口是几楼", "C36登机口在几楼帮我付钱"]:
            self.assertEqual(gate_question(text, other), text)
        for pre in ["不去", "我没说要去还是", "别去", "取消导航去", "停止导航到"]:
            self.assertEqual(corroborate_gate(pre+"12登机口", pre+"B十二登机口"), pre+"12登机口")

    def test_gate_homophone_checks_entire_number(self):
        from recognition import select_noun, glossary
        revise = lambda a,b: select_noun(a,b,glossary([]))
        self.assertEqual(revise("112灯机口在这层吗？", "一百一十二登机口在这层吗"), "112登机口在这层吗？")
        self.assertEqual(revise("去D15号灯机口", "去D十五号登机口"), "去D15号登机口")
        for candidate in ["B十二号登机口", "一百一十二登机口", "十二号登机口", "一二三号登机口", "不用去112号登机口"]:
            self.assertEqual(revise("112号灯机口",candidate), "112号灯机口")

    def test_gate_numbers_need_acoustic_evidence(self):
        from recognition import corroborate_gate
        self.assertEqual(corroborate_gate("12登机口怎么走？", "b 十二登机口怎么走"), "B12登机口怎么走？")
        self.assertEqual(corroborate_gate("36号登机口在哪", "c三十六号登机口在哪"), "C36号登机口在哪")
        for code in ["112", "一百一十二", "123", "B123", "A12", "A 12", "B一二三", "C12", "11 2", "B13"]:
            utterance = code + "登机口怎么走？"
            self.assertEqual(corroborate_gate(utterance, "b 十二登机口怎么走"), utterance)
        for other in ["一十二", "十二", "第十二", "b一百一十二", "b 十二三", "ab十二", "B一二三"]:
            self.assertEqual(corroborate_gate("12登机口", other + "登机口"), "12登机口")
        self.assertEqual(corroborate_gate("幺二号登机口", "b幺二号登机口"), "B12号登机口")
        self.assertEqual(corroborate_gate("12登机口", "b幺二幺登机口"), "12登机口")
        for x in range(1000):
            if x != 12:
                q = f"去{x}登机口"
                self.assertEqual(corroborate_gate(q, "去B十二登机口"), q)
        self.assertEqual(corroborate_gate("12码", "B十二码"), "12码")
        self.assertEqual(corroborate_gate("不要去12登机口", "我要去B十二登机口"), "不要去12登机口")

    def test_aligned_relations_can_go_both_ways(self):
        for a, b in [('through', 'to'), ('to', 'through'), ('from', 'to'), ('into', 'around')]:
            with self.subTest(first=a, second=b):
                phrase = f"Take the train {a} the city."
                self.assertEqual(refine_english(phrase, f"TAKE THE TRAIN {b.upper()} THE CITY"),
                                 f"TAKE THE TRAIN {a.upper()} THE CITY")

    def test_no_blind_replacement(self):
        for first, second in [
            ("Look in the bag.", "LOOK ON YOUR BAG"),
            ("Go to the gate.", "GO INTO GATE FOUR"),
            ("Walk to the train.", "WALK THROUGH THE BUSY STATION"),
            ("Come find the book.", "COME GET THE BOOK"),
        ]:
            self.assertEqual(refine_english(first, second), second)
        self.assertEqual(refine_english("Which platform?", ""), "Which platform?")

    def test_language_switch(self):
        for text, language in [("入場できますか", "ja"), ("목적지", "ko")]:
            self.assertEqual(detect_language(text, True), language)
            self.assertEqual(detect_language(text), "other")
        self.assertEqual(detect_language("안녕 こんにちは", True), "other")
        self.assertEqual(detect_language("한국어 Русский", True), "other")

    def test_restricted_relay(self):
        config = {"ip": "192.0.2.2", "minPort": 4000, "maxPort": 4010}
        sdp = ("m=audio 7000 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 192.0.2.99\r\n"
               "a=candidate:1 1 udp 30 192.0.2.2 4001 typ host\r\n"
               "a=candidate:2 1 udp 20 192.0.2.3 4001 typ relay\r\n"
               "a=candidate:3 1 udp 20 192.0.2.2 4011 typ relay\r\n"
               "a=candidate:4 1 tcp 20 192.0.2.2 4009 typ relay\r\n")
        with self.assertRaises(ValueError):
            relay_sdp(sdp, config)
        out = relay_sdp(sdp + "a=candidate:5 1 udp 10 192.0.2.2 4003 typ relay raddr 192.0.2.99 rport 4321\r\n", config)
        self.assertEqual(out.count("a=candidate:"), 1)
        self.assertNotIn("192.0.2.99", out)
        self.assertIn("192.0.2.2 4003 typ relay", out)

    def test_pdf_citation(self):
        self.assertEqual([page_number(n) for n in (2, 10, 11, 21, 100, 105, 110, 160)],
                         ["二", "十", "十一", "二十一", "一百", "一百零五", "一百一十", "一百六十"])
        line = "东区四号厅\n来源《旅客手册》 · 第 4 页 · 扫描识别，请核对原件"
        spoken = spoken_reference(line)
        self.assertIn("旅客手册的第四页", spoken)
        self.assertIn("扫描识别内容，请核对原件", spoken)
        self.assertEqual(spoken_reference("第 3 页是原文。"), "第 3 页是原文。")


if __name__ == '__main__':
    unittest.main(testRunner=unittest.TextTestRunner(stream=sys.stdout, verbosity=2))
