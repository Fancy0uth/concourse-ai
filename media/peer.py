"""One browser connection with a single media timeline and interruptible speech."""
import asyncio
from collections import deque
from dataclasses import dataclass
from fractions import Fraction
import ipaddress
import json
import os
import math
import re
import secrets
import time
import unicodedata

import aiortc
import av
import numpy as np
from aiortc import MediaStreamTrack, RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
from aiortc.mediastreams import MediaStreamError
from aiortc.jitterbuffer import JitterBuffer

from speech import RATE, SpeechWindow, introduction, resample, speech_parts
from early_decode import EarlyDecode

AUDIO_RATE = 48000
FPS = 30
PACKET = AUDIO_RATE // 50
MAX_OVERDUE_PACKETS = 4

# A pause after the conjunction of a choice or in the middle of a refused
# destination can turn the next half into an apparently independent gate.
_OPEN_GATE = re.compile(
    r"(?:(?:(?<![a-z0-9])[a-z]\s*[-,]?\s*|(?:\bgate|登机[口门])\s*)"
    r"[0-9零〇一幺二三四五六七八九十百千]+(?:\s*号?\s*登机[口门])?"
    r"|[0-9零〇一幺二三四五六七八九十百千]+\s*号?\s*登机[口门]"
    # A qualifier can survive even when a letter does not. Do not
    # release “应该是十二还是…” as a separate, complete question.
    r"|^\s*(?:请问)?(?:(?:应该|到底|究竟)?是)?\s*第?[0-9零〇一幺二三四五六七八九十百千]{1,7}\s*号?)$",
    re.IGNORECASE,
)
_CHOICE_END = re.compile(r"[\s,、。.:…?!]*(?:还是|或(?:者|是)?|和|与|跟|\b(?:or|vs|and))[\s,、。.:…?!]*$", re.I)
# A short unlettered destination can be the first half of a comparison.
# Only cover a bare travel clause. Ordinary questions and complete codes
# still go straight through. Never make a number into a confirmed route.
_BARE_DESTINATION = re.compile(
    r"(?:(?:我|我们)?(?:想|要)?(?:去|到)|[一1][到道])?第?[0-9零〇一幺二三四五六七八九十百千]{1,7}号?登机[口门][。,、…]*"
)
_OPTION_START = re.compile(r"^[,，\s、]*(?:还是|或(?:者|是)?|和|与|跟|\b(?:or|vs|and)\b)", re.I)
_OPEN_REFUSAL = re.compile(
    r"(?:我们?|请|麻烦)?(?:不(?:要|想|用|愿意|能|准备|打算)|别|勿|无需)"
    # A cut can end right after a damaged 到 and the spoken letter.
    # Require a travel verb with an object before accepting a homophone.
    r"(?:(?:再|给我|带我|让我|把我|帮我|替我){0,2}(?:去|到|前往|导航到|带到)"
    r"|(?:再)?(?:带|让|帮|给|替|领|把)[,。]?我(?:们)?[,。]?(?:去|前往|导航到|[到道倒逗]))"
    r"[a-z\u3400-\u9fff]?[。!?.,、…]*",
    re.I,
)
_NEW_QUERY = re.compile(r"^\s*(?:请|帮我|请帮我)?(?:查|搜|我想买|改去|换成|推荐)|^\s*(?:check|show|find)\b", re.I)

# An optional correction can contain only an unmodified, short question
# about a single explicit gate. No guesses, partial turns or personal data.
_EDITABLE_GATE = re.compile(
    r"(?:请问|请带我去|带我去|带我到|我要去|到|去)? ?[A-Za-z] ?(?:[0-9]{1,4}|[零〇一幺二三四五六七八九]{1,4})号?登机[口门]"
    r"(?:怎么[走去]|在哪[儿里]?|在几楼|还有多远|有多远|远吗)?[。？?]?"
)


_SALES_CHANGE = re.compile(
    r"不买|(?:不[要用想]|别|拒绝|没说要).{0,5}(?:买|卖|选|换|查|订|加购)|没说要|"
    r"下单|退款|退货|退掉|换货|取消.{0,18}订单|"
    r"支付|付款|转账|撤销订单|授权扣款"
)
_POLICY = re.compile(
    r"怎么|如何|能否|可否|可以吗|支付方式|付款方式|流程|规则|政策|教程|支持|什么|多久|失败|为什么|期限|条件|几天"
)
_SHOP_POLICY = re.compile(r"退换|退货|退款|换货|订单|支付|付款|下单")
_NAMED_CHANGE = re.compile(r"取消|撤销|退换|换一?个|换一?件|换一?款|不要|没(?:有)?同意")
_LOOKUP = re.compile(
    r"查|查询|价格|多少钱|售价|价钱|库存|有货|余量|还剩|尺码|几双|多少码|"
    r"胸宽|袖长|衣长|后领(?:中心)?(?:至|到)袖口|成衣尺寸|实物尺寸|镜框总宽|鞋底全长"
)
# An incomplete product title followed by an isolated size or lookup
# may be one VAD-split request. Never reuse the earlier selected product.
_RETAIL_TAIL = re.compile(
    r"库存|余量|有货|还剩|价格|多少钱|售价|价钱|尺码|规格|尺寸|胸宽|胸围|肩宽|衣长|袖长|"
    r"\b(?:stock|price|size|measurements?)\b|(?<![a-z0-9])(?:[2-9二两三四五六七八九]?x{1,4}[sl]|[sml])(?:码|号|$|的)|\d{2}(?:\.\d)?码",
    re.I
)
_NON_PRICE = re.compile(
    r"怎么|如何|说明书|手册|排障|故障|维修|设置|安装|配网|重置|保修|连接|操作|教程|帮助|使用|"
    r"路线|带我|导航|怎么走|在哪|门店|推荐|对比|比较|介绍|优惠|搭配|试穿|适合"
)


def partial_title(text, products):
    """Only hold a literal, unfinished public title, never a request."""
    head = text.strip().removesuffix("。")
    if (not re.fullmatch(r"[\u4e00-\u9fff]{4,8}", head)
            or any(name in head for name in products)
            or _LOOKUP.search(head) or _SALES_CHANGE.search(head)
            or re.search(r"订单|不|拒绝|停止|别|取消|登机|不要|电话|验证码", head)):
        return False
    return any(1 <= len(name) - len(head) <= 2 and name.startswith(head) for name in products)


def broken_product(value, products):
    """A clipped title or long phonetic debris must not start a quote."""
    if not products or any(name in value for name in products):
        return False
    if any(4 <= len(value) < len(name) and name.endswith(value) for name in products):
        return True
    # Require garment context as well as a long transliterated fragment.
    # A brand, model, ordinary English query or “这件外套的价格” still works.
    return (bool(re.search(r"外套|球衣|衬衫|夹克|服装|运动衣", value))
            and not _NON_PRICE.search(value)
            and bool(re.search(r"(?i)[a-z]{12,}", value))
            and bool(re.search(r"(?i)(?:xl|xs|码|号)", value)))


def named_product_lookup(text, products):
    # Two sellers can have acoustically identical brand names. For spoken
    # price/stock queries even the primary decoder may spell the other one.
    if not products:
        return None
    value = re.sub(r"[\s,.，。？！?!、]", "", text)
    names = [name for name in products if name in value]
    if not names:
        return None
    # A clipped utterance can contain just a title. Don't turn it into
    # an inventory action. Support and wayfinding still have their own path.
    intent = value
    for name in sorted(names, key=len, reverse=True):
        intent = intent.replace(name, " ")
    if _SHOP_POLICY.search(intent) and _POLICY.search(intent):
        return None
    if re.search(r"不要|别查|取消|退款|支付|付款|确认|下单|订单|预约|授权|退订|转账|密码|短信|购买", intent):
        return {}
    if not _LOOKUP.search(intent):
        return None if _NON_PRICE.search(intent) else {}
    # An ambiguous reading must not have a default choice. Preserve the
    # rest of the query verbatim, and never send a code or stock count.
    if len(names) != 1 or text.count(names[0]) != 1:
        return {}
    from pypinyin import lazy_pinyin
    match = names[0]
    sound = lazy_pinyin(match)
    options = sorted({n for n in products if len(n) == len(match) and lazy_pinyin(n) == sound})
    return {"matched": match, "options": options} if 1 <= len(options) <= 3 else {}


def destination_prefix(text):
    if len(text) > 160:
        return None
    normalized = unicodedata.normalize("NFKC", text)
    if _OPEN_REFUSAL.fullmatch("".join(normalized.split())):
        return "refusal"
    if _BARE_DESTINATION.fullmatch("".join(normalized.split())):
        return "number"
    end = _CHOICE_END.search(normalized)
    if end and _OPEN_GATE.search(normalized[:end.start()]):
        return "choice"
    return None


@dataclass
class Clip:
    start: float
    sound: np.ndarray
    poses: np.ndarray | None

    @property
    def end(self):
        return self.start + len(self.sound) / AUDIO_RATE

    def sample_at(self, when):
        # Absolute time subtraction can turn a pose boundary into e.g.
        # 6.999999999 frames. Use the same integer sample on both tracks.
        return round((when - self.start) * AUDIO_RATE)


class Output(MediaStreamTrack):
    """Use a shared clock and protect brief audio onsets from scheduler jitter."""

    def __init__(self, peer, kind):
        super().__init__()
        self.peer = peer
        self.kind = kind
        self.rate = 50 if kind == "audio" else FPS
        self.index = 0
        self.attention = 0.

    async def recv(self):
        if self.readyState != "live" or self.peer.closed:
            raise MediaStreamError
        peer = self.peer
        if peer.origin is None:
            peer.origin = time.monotonic()
        due = math.floor((time.monotonic() - peer.origin) * self.rate)
        # Recover up to four 20 ms packets after a short scheduling stall.
        # Always re-read the current clips so an interruption also cancels
        # overdue speech. Longer stalls and late video skip to the live clock.
        if self.kind == "video" or due - self.index > MAX_OVERDUE_PACKETS:
            self.index = max(self.index, due)
        n = self.index
        self.index += 1
        timestamp = peer.origin + n / self.rate
        await asyncio.sleep(max(0, timestamp - time.monotonic()))
        clip = peer.active(timestamp)
        offset = clip.sample_at(timestamp) if clip else 0
        if self.kind == "audio":
            data = np.zeros((1, PACKET), dtype=np.int16)
            if clip:
                samples = clip.sound[offset:offset + PACKET]
                data[0, :len(samples)] = samples
                if not peer.started:
                    peer.started = True
                    peer.send("playing", turn=peer.turn, firstPacketMs=round((timestamp - peer.requested) * 1000))
            frame = av.AudioFrame.from_ndarray(data, format="s16", layout="mono")
            frame.pts = n * PACKET
            frame.sample_rate = AUDIO_RATE
            frame.time_base = Fraction(1, AUDIO_RATE)
            return frame
        pose = None
        if peer.video and clip is not None and clip.poses is not None:
            pose = clip.poses[min(len(clip.poses) - 1, offset * FPS // AUDIO_RATE)]
        engine = peer.engine
        # LAM idle frames are live 3D renders too. Always schedule them off
        # the event loop. Attention belongs to this track and contains no audio.
        if not peer.video:
            image = np.zeros((620, 480, 3), np.uint8)
        elif pose is not None or peer.guide:
            generation = peer.generation
            try:
                options = ()
                if peer.guide:
                    target = float(peer.mic and peer.in_voice and pose is None)
                    self.attention += (.17 if target else .11) * (target-self.attention)
                    options = peer.guide, peer.dark, peer.look, self.attention
                image = await asyncio.to_thread(engine.frame, n, pose, *options)
                if generation != peer.generation:
                    image = await asyncio.to_thread(engine.frame, n, None, *options)
            except Exception:
                peer.video = False
                peer.send("degraded", mode="audio")
                image = np.zeros((620, 480, 3), np.uint8)
        else:
            image = engine.frame(n)
        frame = av.VideoFrame.from_ndarray(image, format="bgr24")
        frame.pts = n * (90000 // FPS)
        frame.time_base = Fraction(1, 90000)
        return frame


def tune_local_audio(pc, address, relay):
    """Reduce microphone prefetch only before a direct loopback negotiation."""
    if (relay or os.environ.get("LIVEX_LOCAL_AUDIO") == "0"
            or getattr(aiortc, "__version__", None) != "1.17.2"):
        return False
    try:
        host = ipaddress.ip_address(address)
    except ValueError:
        return False
    if not (getattr(host, "ipv4_mapped", None) or host).is_loopback:
        return False
    # aiortc has no per-receiver public setter in the pinned release.
    # Use a fresh library buffer on this audio transceiver only. Keep its
    # full 16-packet reordering window. Leave video, TURN and LAN alone.
    audio = [t.receiver for t in pc.getTransceivers() if t.kind == "audio"]
    if len(audio) != 1 or pc.remoteDescription or pc.localDescription:
        return False
    slot = "_RTCRtpReceiver__jitter_buffer"
    current = getattr(audio[0], slot, None)
    if (type(current) is not JitterBuffer or current.capacity != 16
            or getattr(current, "_keep", None) != 3
            or getattr(current, "_is_video", True)
            or getattr(current, "_origin", -1) is not None):
        return False
    # A complete Opus frame still waits for the next timestamp. Avoid
    # retaining another three complete 20 ms frames after that boundary.
    setattr(audio[0], slot, JitterBuffer(capacity=current.capacity, prefetch=1))
    return True


class Peer:
    def __init__(self, runtime, engine, guide='lan', dark=False, relay=None, look=None, voice="auto",
                 places=(), products=(), *, address=None):
        self.runtime = runtime
        self.engine = engine["impl"] if engine else None
        self.engine_id = engine["id"] if engine else None
        self.id = secrets.token_urlsafe(24)
        servers = [RTCIceServer(**relay["ice"])] if relay else []
        self.pc = RTCPeerConnection(RTCConfiguration(iceServers=servers))
        self.created = self.touched = time.monotonic()
        self.guide = guide if self.engine_id == "lam_audio" else None
        self.dark = bool(self.guide and dark)
        self.look = look
        self.voice = voice
        self.places = tuple(places)
        self.products = tuple(products)
        self.video = self.engine is not None
        self.video_sender = None
        self.pc.addTrack(Output(self, "audio"))
        self.local_audio = tune_local_audio(self.pc, address, relay)
        self.origin = None
        self.clips = deque()
        self.channel = None
        self.turn = ""
        self.generation = 0
        self.requested = 0
        self.started = False
        self.closed = False
        self.mic = False
        self.interpreting = False
        self.mic_epoch = 0
        self.prefix = None
        self.title_fragment = False
        self.prefix_timer = None
        self.catalog_tail_until = 0.
        self.in_voice = False
        self.processing = False
        self.waiting_segment = None
        self.early = None
        self.speaking_task = None
        self.tasks = set()
        self.pc.on("track", self.on_track)
        self.pc.on("datachannel", self.on_channel)
        self.pc.on("connectionstatechange", self.on_state)

    def task(self, coro):
        job = asyncio.create_task(coro)
        self.tasks.add(job)
        job.add_done_callback(self.tasks.discard)
        return job

    async def connect(self, sdp):
        self.video = self.video and "m=video" in sdp
        if self.video:
            self.video_sender = self.pc.addTrack(Output(self, "video"))
        await self.pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type="offer"))
        await self.pc.setLocalDescription(await self.pc.createAnswer())
        return {"type": "answer", "sdp": self.pc.localDescription.sdp, "id": self.id,
                "video": self.video, "voice": self.voice, "engine": self.engine_id if self.video else None,
                "guide": self.guide if self.video else None, "dark": self.dark if self.video else False}

    async def on_state(self):
        if self.pc.connectionState in {"closed", "failed"}:
            await self.close()

    def send(self, kind, **data):
        if self.channel and self.channel.readyState == "open" and not self.closed:
            self.channel.send(json.dumps({"type": kind, **data}, ensure_ascii=False))

    def on_channel(self, channel):
        if channel.label != "livex" or self.channel:
            channel.close()
            return
        self.channel = channel
        channel.on("message", self.on_message)
        channel.on("close", lambda: self.task(self.close()))
        self.send("ready", video=self.video)

    def on_message(self, message):
        if not isinstance(message, str) or len(message) > 2500 or self.closed:
            return
        try:
            data = json.loads(message)
        except (TypeError, ValueError):
            return
        if not isinstance(data, dict):
            return
        action = data.get("type")
        now = time.monotonic()
        self.touched = now
        if action == "speak":
            text = data.get("text")
            if not isinstance(text, str) or not text.strip() or len(text) > 600:
                return
            if now - self.requested < 0.16:
                self.send("error", reason="busy")
                return
            self.catalog_tail_until = 0.
            self.interrupt("next")
            self.requested = now
            self.turn = str(data.get("turn", ""))[:64]
            language = data.get("language", "auto")
            if language not in ("auto", "zh", "en", "ja", "ko"):
                self.send("error", reason="language")
                return
            self.speaking_task = self.task(self.speak(self.runtime.clean(text), self.generation, language))
        elif action == "interrupt":
            self.interrupt("manual")
        elif action == "video":
            if data.get("enabled") is False and self.video_sender:
                self.video = False
                self.video_sender.replaceTrack(None)
                self.video_sender = None
        elif action == "mic":
            self.drop_early()
            self.mic = data.get("enabled") is True
            self.interpreting = self.mic and data.get("interpret") is True
            self.mic_epoch += 1
            self.catalog_tail_until = 0.
            self.waiting_segment = None
            self.in_voice = False
            self.clear_prefix()
        elif action == "ping":
            self.send("pong")

    def interrupt(self, reason):
        self.generation += 1
        if self.speaking_task and not self.speaking_task.done():
            self.speaking_task.cancel()
        self.speaking_task = None
        self.clips.clear()
        self.started = False
        if reason != "next":
            self.send("interrupted", turn=self.turn, reason=reason)

    def active(self, when):
        # A video render can get here while the last syllable is still
        # being sent. Keep the clip through the bounded recovery interval.
        retain = (MAX_OVERDUE_PACKETS + 1) * PACKET / AUDIO_RATE
        while self.clips and self.clips[0].end < when - retain:
            self.clips.popleft()
        if self.started and not self.clips and (not self.speaking_task or self.speaking_task.done()):
            self.send("ended", turn=self.turn)
            self.started = False
        return next((c for c in self.clips
                     if c.start <= when and c.sample_at(when) < len(c.sound)), None)

    async def speak(self, text, generation, language="auto"):
        try:
            for part in speech_parts(text):
                while len(self.clips) >= 2:
                    await asyncio.sleep(0.08)
                pcm = await self.runtime.synthesize(part, language, self.voice)
                if generation != self.generation:
                    return
                poses = None
                timeline = None
                if self.video:
                    try:
                        generate = (getattr(self.engine.pose, "perform", None) or
                                    getattr(self.engine.pose, "stream", None))
                        if generate:
                            timeline = generate(pcm)
                            poses = await asyncio.to_thread(next, timeline)
                        else:
                            poses = await asyncio.to_thread(self.engine.pose, pcm)
                    except Exception:
                        self.video = False
                        self.send("degraded", mode="audio")
                if generation != self.generation or self.closed:
                    return
                data = np.clip(resample(pcm, RATE, AUDIO_RATE) * 32767, -32767, 32767).astype(np.int16)
                # Quantize to the audio packet boundary while keeping video on the same clock.
                now = time.monotonic()
                origin = self.origin or now
                first = max(now + 0.016, self.clips[-1].end + 0.045 if self.clips else now)
                start = origin + math.ceil((first - origin) * 50) / 50
                clip = Clip(start, data, poses)
                self.clips.append(clip)
                while timeline is not None and self.video:
                    try:
                        prefix = await asyncio.to_thread(next, timeline, None)
                    except Exception:
                        self.video = False
                        self.send("degraded", mode="audio")
                        break
                    if generation != self.generation or self.closed:
                        return
                    if prefix is None:
                        break
                    clip.poses = prefix
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print("Speech error", type(exc).__name__, flush=True)
            self.send("error", reason="speech", turn=self.turn)

    def on_track(self, track):
        if track.kind == "audio":
            self.task(self.listen(track))

    def drop_early(self):
        if getattr(self, "early", None):
            self.early.dispose()
            self.early = None

    def detectors(self, interpreting):
        speech = self.runtime.speech
        window = SpeechWindow(speech.detector(interpreting), interpreting)
        early = None
        if not interpreting and hasattr(speech, "early_detector"):
            try:
                predictor = speech.early_detector()
                if predictor is not None:
                    early = EarlyDecode(predictor)
            except Exception:
                pass  # optional optimization, main detector stays live
        return window, early

    def vocabulary(self):
        return (self.places, self.products) if getattr(self, "products", ()) else (self.places,)

    async def listen(self, track):
        resampler = None
        pending = np.empty(0, np.float32)
        epoch = -1
        window = None
        try:
            while not self.closed:
                wait_started = time.monotonic()
                try:
                    frame = await asyncio.wait_for(track.recv(), timeout=0.36)
                except TimeoutError:
                    # A Web Audio source or Opus DTX can stop sending packets
                    # entirely during silence, so VAD would never see an end.
                    if not self.mic:
                        resampler = window = None
                        pending = np.empty(0, np.float32)
                    elif epoch == self.mic_epoch and window is not None and window.active:
                        idle_ms = round(1000 * (time.monotonic() - wait_started))
                        if self.early:
                            self.early.clear()
                            try:
                                self.early.window.take(packet_gap=True)
                            except Exception:
                                self.drop_early()
                        segment = window.take(packet_gap=True)
                        self.in_voice = False
                        pending = np.empty(0, np.float32)
                        if segment is not None:
                            self.queue_segment(segment, epoch, ending=window.ending, idle_ms=idle_ms)
                            segment = None
                    continue
                if not self.mic:
                    resampler = window = None
                    pending = np.empty(0, np.float32)
                    continue
                if self.mic_epoch != epoch:
                    epoch = self.mic_epoch
                    pending = np.empty(0, np.float32)
                    # Loading a per-microphone ONNX detector on the main loop
                    # can stall other peers' outbound packets. Never process
                    # this frame if permission changed during initialization.
                    resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
                    window, preview = await asyncio.to_thread(self.detectors, self.interpreting)
                    if self.closed or not self.mic or epoch != self.mic_epoch:
                        resampler = window = None
                        continue
                    self.drop_early()
                    self.early = preview
                for block in resampler.resample(frame):
                    samples = block.to_ndarray().ravel().astype(np.float32) / 32768.0
                    pending = np.concatenate((pending, samples))
                    while pending.size >= 512:
                        chunk = pending[:512]
                        started = window.feed(chunk)
                        pending = pending[512:]
                        if started:
                            self.in_voice = True
                            if self.prefix_timer:
                                self.prefix_timer.cancel()
                                self.prefix_timer = None
                            self.touched = time.monotonic()
                            if self.clips or (self.speaking_task and not self.speaking_task.done()):
                                self.interrupt("vad")
                            self.send("hearing")
                        if self.early:
                            try:
                                self.early.feed(
                                    chunk, started, window.active, epoch, self.runtime.speech.recognize_visit,
                                    self.vocabulary(), available=not self.processing and len(self.runtime.peers) <= 1,
                                )
                            except Exception:
                                self.drop_early()
                        segment = window.take()
                        self.in_voice = window.active
                        if segment is not None:
                            self.queue_segment(segment, epoch, ending=window.ending)
                            segment = None
        except (MediaStreamError, asyncio.CancelledError):
            return
        except Exception as exc:
            print("Input error", type(exc).__name__, flush=True)
            self.send("error", reason="microphone")
        finally:
            self.drop_early()

    def clear_prefix(self):
        if self.prefix_timer:
            self.prefix_timer.cancel()
            self.prefix_timer = None
        self.prefix = None
        self.title_fragment = False

    def flush_prefix(self, epoch):
        if epoch != self.mic_epoch:
            return
        prefix = self.prefix
        title = prefix and getattr(self, "title_fragment", False)
        self.clear_prefix()
        if prefix and not self.closed and self.mic and epoch == self.mic_epoch:
            if title:
                self.catalog_tail_until = time.monotonic() + 20.
                self.send("error", reason="product")
            else:
                self.send("transcript", text=prefix[0], language=prefix[1], timing=prefix[2])

    def transcribed(self, text, language, epoch, timing=None):
        if self.closed or not self.mic or epoch != self.mic_epoch:
            return
        prefix = self.prefix
        title = prefix and getattr(self, "title_fragment", False)
        self.clear_prefix()
        catalogue_tail = time.monotonic() < getattr(self, "catalog_tail_until", 0.)
        self.catalog_tail_until = 0.
        if not text or language not in ("zh", "en", "ja", "ko"):
            self.send("error", reason="language")
            return
        # Neither reading of a disputed code is a visitor instruction.
        # Discard any leading fragment as well. No candidate is persisted.
        if timing and timing.get("acoustic") == "ordinal" and prefix:
            self.send("error", reason="gate")
            return
        if timing and timing.get("acoustic") == "gate_review":
            if not prefix and not self.interpreting and language == "zh" and _EDITABLE_GATE.fullmatch(text):
                self.send("error", reason="gate", draft=text, timing=timing)
            else:
                self.send("error", reason="gate", timing=timing)
            return
        # A catalogue-biased spelling can be a different brand with the
        # same pronunciation. Never submit it as the visitor's own words.
        corrected = timing and timing.get("acoustic") == "catalog"
        catalog = getattr(self, "products", ()) if language == "zh" and not self.interpreting else ()
        intent = re.sub(r"[\s,.，。？！?!、]", "", unicodedata.normalize("NFKC", text))
        # A clipped 不 can be heard as 我. A bare spoken purchase
        # declaration should not change the selected item.
        purchase = re.match(r"^(?:我)?要买", intent) and not re.search(r"查|多少|库存|有货|推荐|优惠|价格", intent)
        policy = _POLICY.search(intent) and _SHOP_POLICY.search(intent)
        named_change = _NAMED_CHANGE.search(intent) and any(name in intent for name in catalog)
        if catalog and (purchase or (not policy and (_SALES_CHANGE.search(intent) or named_change))):
            self.send("order_notice")
            return
        if title:
            # A cut can fall inside a name. Both halves must be present
            # verbatim, followed by a complete, read-only request. The
            # resulting card always requires the visitor to choose a name.
            if catalog and (timing or {}).get("acoustic", "primary") == "primary":
                from recognition import complete_title
                combined = complete_title(prefix[0], text, catalog)
                if combined and (card := named_product_lookup(combined, catalog)):
                    self.send("catalog_review", text=combined, language=language,
                              timing={**(timing or {}), "joined": True}, **card)
                    return
            catalogue_tail = True
            prefix = None
        if catalog and timing and timing.get("acoustic") == "size_review":
            # No item button or default size for a disputed reading. The
            # microphone must be turned off before the visitor edits it.
            if prefix or len(text) > 40 or not any(name in intent for name in catalog):
                self.send("error", reason="product")
            else:
                self.send("catalog_review", text=text, language=language, timing=timing, sizeCheck=True)
            return
        if timing and timing.get("acoustic") == "homophone":
            from recognition import glossary, sound_options
            scope = glossary((*getattr(self, "places", ()), *catalog))
            suggestion = sound_options(text, catalog, scope)
            if prefix or not suggestion:
                self.send("error", reason="product")
                return
            span, _, names = suggestion
            self.send("catalog_review", text=text, language=language, timing=timing,
                      matched=span, options=names, bySound=True)
            return
        named = named_product_lookup(text, catalog)
        if corrected or named is not None:
            if prefix or self.interpreting or language != "zh" or len(text) > 40:
                self.send("error", reason="product")
            else:
                if named == {} and any(intent == name for name in catalog):
                    # No option can be confirmed. An immediately following
                    # isolated size must not be attributed to a prior item.
                    self.catalog_tail_until = time.monotonic() + 20.
                self.send("catalog_review", text=text, language=language, timing=timing, **(named or {}))
            return
        if catalogue_tail and not self.interpreting and self.products and _RETAIL_TAIL.search(intent):
            self.send("error", reason="product")
            return
        if broken_product(intent, catalog):
            self.send("error", reason="product")
            return
        # A brief pause between an isolated initial and the rest of a
        # question is not a second request. Leave yes/no/stop immediate.
        lead = text.strip("。！？.!?、，, ")
        initial = (language == "zh" and lead in {"我", "你", "您", "请", "帮", "想", "去", "查", "问", "比"}) or (
            language == "en" and re.fullmatch("[A-Za-z]", lead)
        )
        letter_number = (not self.interpreting and prefix and prefix[1] == "en"
                         and re.match(r"^\s*[0-9一二三四五六七八九零十]", text))
        hold = introduction(text, language) if self.interpreting else initial
        # A letter and its number may arrive in different languages. Keep
        # the original words and never infer the letter from its sound.
        directions = not self.interpreting and language in ("zh", "en")
        pending = destination_prefix(prefix[0]) if directions and prefix and prefix[1] in ("zh", "en") else None
        joined = bool(prefix and (prefix[1] == language or letter_number or pending))
        if ((pending == "refusal" and _NEW_QUERY.match(text)) or
                (pending == "number" and not _OPTION_START.match(text))):
            joined = False
        if joined:
            sep = " " if letter_number else {"zh": "，", "ja": "、"}.get(language, " ")
            text = prefix[0].rstrip("。！？.!?、，, …") + sep + text
        fragment = destination_prefix(text) if directions else None
        self.title_fragment = bool(catalog and not prefix and not fragment
                                   and (timing or {}).get("acoustic", "primary") == "primary"
                                   and partial_title(text, catalog))
        if (hold and not joined) or fragment or self.title_fragment:
            self.prefix = (text, language, timing)
            if not self.in_voice and self.waiting_segment is None:
                delay = 0.85 if self.interpreting else 0.5
                if fragment == "number":
                    # At most nine VAD blocks including time spent decoding.
                    # Starting to hear a second option cancels this timer.
                    timing_ms = timing or {}
                    spent = timing_ms.get("queueMs", 0) + timing_ms.get("decodeMs", 0)
                    delay = max(0, 288 - spent) / 1000
                self.prefix_timer = asyncio.get_running_loop().call_later(delay, self.flush_prefix, epoch)
            return
        if timing:
            timing["joined"] = joined
        self.send("transcript", text=text, language=language, timing=timing)

    def queue_segment(self, segment, epoch, *, ending='vad', idle_ms=0):
        utterance, tail_ms = segment
        if utterance.size <= 2400:
            if getattr(self, "early", None):
                self.early.clear()
            if not self.processing:
                self.clear_prefix()
                self.send("error", reason="recognition")
            return
        # Keep duration measurements anonymous. The detector's trailing
        # samples are an audio interval, not an end-to-end wall clock.
        timing = {
            "tailMs": tail_ms,
            "ending": ending,
            "idleMs": idle_ms,
        }
        if self.local_audio:
            timing["prefetchFrames"] = 1
        job = (utterance, epoch, timing, time.monotonic())
        if self.processing:
            # Keep one pending segment when inference overlaps the next
            # phrase. A permission or language change discards it.
            if self.waiting_segment is None:
                self.waiting_segment = job
            else:
                self.send("error", reason="recognition")
            return
        self.processing = True
        self.task(self.recognize(*job))

    async def recognize(self, utterance, epoch, timing, queued_at):
        try:
            if self.closed or not self.mic or epoch != self.mic_epoch:
                return
            started = time.monotonic()
            timing["queueMs"] = round(1000 * (started - queued_at))
            visit = getattr(self.runtime.speech, "recognize_visit", None)
            if visit is not None and not self.interpreting:
                prepared = self.early.claim(utterance, epoch) if getattr(self, "early", None) else None
                result = await prepared[0] if prepared else None
                if self.closed or not self.mic or epoch != self.mic_epoch:
                    return
                if result is None:
                    result = await asyncio.to_thread(visit, utterance, *self.vocabulary())
                elif prepared:
                    timing["earlyLeadMs"] = round(1000 * (started - prepared[1]))
                text, language, timing["acoustic"] = result
            else:
                text, language = await asyncio.to_thread(self.runtime.speech.recognize, utterance)
            timing["decodeMs"] = round(1000 * (time.monotonic() - started))
            self.transcribed(self.runtime.clean(text), language, epoch, timing)
        except Exception:
            if self.mic and self.mic_epoch == epoch and not self.closed:
                self.clear_prefix()
                self.send("error", reason="recognition")
        finally:
            waiting, self.waiting_segment = self.waiting_segment, None
            if waiting and self.mic and not self.closed and waiting[1] == self.mic_epoch:
                self.task(self.recognize(*waiting))
            else:
                self.processing = False

    async def close(self):
        if self.closed:
            return
        self.closed = True
        self.drop_early()
        self.waiting_segment = None
        self.clear_prefix()
        self.runtime.peers.pop(self.id, None)
        self.interrupt("closed")
        for task in self.tasks.copy():
            if task is not asyncio.current_task():
                task.cancel()
        try:
            await self.pc.close()
        finally:
            if self.look is not None:
                await asyncio.to_thread(self.engine.discard, self.look)
