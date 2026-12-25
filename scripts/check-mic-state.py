"""No microphone or connection needed. Exercise delayed ASR and media consent changes."""
import asyncio
from collections import deque
import json
from pathlib import Path
import sys
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

import av
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "media"))
from peer import AUDIO_RATE, FPS, PACKET, Clip, Output, Peer
from recognition import gate_conflict


async def audio_pacing():
    # Simulate a delayed event loop without changing asyncio's own clock.
    origin = 100.0
    data = np.arange(PACKET * 16, dtype=np.int16)
    clip = Clip(origin, data, None)
    stream = Output(SimpleNamespace(closed=False, origin=origin, started=True,
                                    active=lambda _: clip), "audio")
    try:
        points = []
        for ms in (0, 64, 64, 64, 211):
            with patch("peer.time", SimpleNamespace(monotonic=lambda: origin + ms / 1000)):
                frame = await stream.recv()
            assert frame.sample_rate == AUDIO_RATE
            points.append(frame.pts // PACKET)
            assert np.array_equal(frame.to_ndarray()[0], data[frame.pts:frame.pts + PACKET])
        print("Audio packet timeline for 0/64/64/64/211 ms:", points)
        assert points == [0, 1, 2, 3, 10]
    finally:
        stream.stop()


async def audio_recovery():
    events = []
    p = Peer.__new__(Peer)
    p.origin, p.closed, p.started = 100.0, False, True
    p.generation, p.turn, p.speaking_task = 0, "audio", None
    p.send = lambda kind, **kw: events.append(kind)
    wave = np.repeat(np.arange(1, 19, dtype=np.int16), PACKET)
    p.clips = deque([Clip(p.origin, wave, None)])
    stream = Output(p, "audio")

    async def read(ms, packet, value):
        with patch("peer.time", SimpleNamespace(monotonic=lambda: p.origin + ms / 1000)):
            frame = await stream.recv()
        assert frame.pts == packet * PACKET and np.all(frame.to_ndarray() == value)

    try:
        await read(0, 0, 1)
        for n in range(1, 6):
            await read(103, n, n + 1)
        # Five overdue packets are outside the recovery window.
        await read(222, 11, 12)
        await read(323, 12, 13)
        p.interrupt("vad")
        for n in range(13, 17):
            await read(323, n, 0)
        assert events == ["interrupted"] and not p.clips
        # Video may run ahead of audio at a clip boundary.
        p.clips.append(Clip(p.origin, wave, None))
        p.started = True
        assert p.active(p.origin + .44) is None and p.clips
        await read(421, 17, 18)
        assert p.active(p.origin + .48) is None and not p.clips
        assert events == ["interrupted", "ended"]
        print("Verified short audio stall recovery, long stall skip, interruption and last packet")
    finally:
        stream.stop()


async def pose_pacing():
    # Cover all five packet phases against the 30 Hz video clock.
    # The integer reference never uses a floating point clip time.
    probes = []
    poses = np.arange(60)
    wave = np.zeros(AUDIO_RATE * 2, np.int16)
    image = np.zeros((8, 8, 3), np.uint8)
    seen = []
    engine = SimpleNamespace(frame=lambda n, pose: seen.append((n, int(pose))) or image)
    for origin in (0.0, 100.5, 1_100_000.0):
        # No phantom packet or last-pose hold at the exclusive end.
        for length in (2, 5, 11, 33, 50):
            clip = Clip(origin + 10 / 50, wave[:length * PACKET], poses)
            timeline = SimpleNamespace(clips=[clip], started=False)
            assert Peer.active(timeline, origin + 9 / 50) is None
            assert Peer.active(timeline, origin + (10 + length) / 50 - 1 / AUDIO_RATE) is clip
            assert Peer.active(timeline, origin + (10 + length) / 50) is None
        for packet in range(10, 15):
            clip = Clip(origin + packet / 50, wave, poses)
            client = SimpleNamespace(closed=False, origin=origin, video=True, engine=engine,
                                     guide=None, generation=0, active=lambda _: clip)
            stream = Output(client, "video")
            stream.index = (packet * FPS + 49) // 50
            seen.clear()
            try:
                for n in range(stream.index, stream.index + len(poses)):
                    when = origin + n / FPS
                    assert clip.start <= when < clip.end
                    with patch("peer.time", SimpleNamespace(monotonic=lambda: when)):
                        frame = await stream.recv()
                    assert frame.pts == n * (90000 // FPS)
                    expected = (n * 50 - packet * FPS) // 50
                    assert seen[-1] == (n, expected), (origin, packet, n, expected, seen[-1])
                assert [pose for _, pose in seen] == poses.tolist()
                probes.append(len(seen))
            finally:
                stream.stop()
    print("Verified", sum(probes), "video poses across all audio packet phases")


async def segment_overlap():
    # Back-to-back detector results may arrive before the ASR task runs.
    calls, events = [], []

    def decode(samples):
        calls.append(int(samples[0]))
        return ("你。" if calls[-1] == 1 else "1二登机口怎么走？", "zh")

    runtime = SimpleNamespace(speech=SimpleNamespace(recognize=decode), peers={}, clean=lambda text: text)
    p = Peer(runtime, None)
    p.send = lambda kind, **event: events.append((kind, event))

    def queue(n):
        p.queue_segment((np.full(3200, n, np.float32), 200), p.mic_epoch)

    async def drain():
        while p.processing:
            await asyncio.sleep(.001)

    try:
        p.on_message('{"type":"mic","enabled":true}')
        queue(1)
        queue(2)
        assert p.waiting_segment is not None
        await asyncio.wait_for(drain(), timeout=3)
        assert calls == [1, 2] and len(events) == 1
        kind, fields = events.pop()
        timing = fields.pop("timing")
        assert (kind, fields) == ("transcript", {"text":"你，1二登机口怎么走？", "language":"zh"})
        assert timing["tailMs"] == 200 and timing["idleMs"] == 0 and timing["joined"]
        assert timing["decodeMs"] >= 0 and timing["queueMs"] >= 0
        queue(3)
        queue(4)
        p.on_message('{"type":"mic","enabled":false}')
        assert p.waiting_segment is None
        await asyncio.wait_for(drain(), timeout=3)
        assert not events and calls == [1, 2]
        print("Overlapping inputs preserved, pending recognition discarded on microphone revocation")
    finally:
        await p.close()


async def revoke_during_setup():
    """Opening a detector in the worker must not keep permission alive."""
    loop = asyncio.get_running_loop()
    opening = asyncio.Event()
    unblock = Event()
    discarded = asyncio.Event()
    processed = []
    delivered = False

    def detector(_):
        loop.call_soon_threadsafe(opening.set)
        assert unblock.wait(2)
        return SimpleNamespace(accept_waveform=processed.append)

    async def recv():
        nonlocal delivered
        if delivered:
            discarded.set()
            await asyncio.Event().wait()
        delivered = True
        frame = av.AudioFrame.from_ndarray(np.zeros((1, 1024), np.int16), format='s16', layout='mono')
        frame.sample_rate = 16000
        return frame

    p = Peer(SimpleNamespace(speech=SimpleNamespace(detector=detector), peers={}), None)
    p.on_message('{"type":"mic","enabled":true}')
    reader = asyncio.create_task(p.listen(SimpleNamespace(recv=recv)))
    try:
        await asyncio.wait_for(opening.wait(), timeout=1)
        p.on_message('{"type":"mic","enabled":false}')
        unblock.set()
        await asyncio.wait_for(discarded.wait(), timeout=1)
        assert not processed and not p.mic
        print('Revocation during asynchronous microphone setup drops the captured frame')
    finally:
        unblock.set()
        reader.cancel()
        await asyncio.gather(reader, return_exceptions=True)
        await p.close()


async def packet_gap():
    # With DTX the microphone can stop delivering packets instead of
    # sending silence. Flush the segment once, unless access was withdrawn.
    for revoke in (False, True):
        events, started, received = [], asyncio.Event(), asyncio.Event()
        wave = (9000 * np.sin(np.arange(4096) * 0.16)).astype(np.int16)
        detector = SimpleNamespace(complete=False, front=SimpleNamespace(start=0, samples=wave / 32768))
        detector.accept_waveform = lambda _: None
        detector.empty = lambda: not detector.complete
        detector.is_speech_detected = lambda: True
        detector.flush = lambda: setattr(detector, 'complete', True)
        detector.pop = lambda: setattr(detector, 'complete', False)
        detector.reset = lambda: setattr(detector, 'complete', False)
        speech = SimpleNamespace(detector=lambda _: detector, recognize=lambda _: ("查库存", "zh"))
        p = Peer(SimpleNamespace(speech=speech, peers={}, clean=lambda t: t), None)

        def record(kind, **payload):
            if kind == "hearing":
                started.set()
            if kind == "transcript":
                events.append(payload)
                received.set()

        async def audio():
            if started.is_set():
                await asyncio.Event().wait()
            frame = av.AudioFrame.from_ndarray(wave[None, :], format='s16', layout='mono')
            frame.sample_rate = 16000
            return frame

        p.send = record
        p.on_message('{"type":"mic","enabled":true}')
        listen = asyncio.create_task(p.listen(SimpleNamespace(recv=audio)))
        try:
            await asyncio.wait_for(started.wait(), timeout=2)
            if revoke:
                p.on_message('{"type":"mic","enabled":false}')
                await asyncio.sleep(.46)
                assert not events
            else:
                await asyncio.wait_for(received.wait(), timeout=2)
                assert len(events)==1 and events[0]["text"]=="查库存"
                assert events[0]["timing"]["idleMs"]>0 and not p.in_voice
                assert events[0]['timing']['ending'] == 'gap'
        finally:
            listen.cancel()
            await asyncio.gather(listen, return_exceptions=True)
            await p.close()
    print("Audio packet gap: one end event, revoked microphone discarded before timeout")


class LatchedDetector:
    """A detector which recognizes the onset but waits indefinitely for an end."""
    def __init__(self):
        self.resets = 0
        self.flushes = 0
        self.chunks = []
        self.front = None

    def accept_waveform(self, chunk):
        self.chunks.append(chunk.copy())

    def is_speech_detected(self):
        return any(np.max(np.abs(x)) > .01 for x in self.chunks)

    def empty(self):
        return self.front is None

    def flush(self):
        self.flushes += 1
        assert self.empty()
        self.front = SimpleNamespace(start=0, samples=np.concatenate(self.chunks))

    def pop(self):
        assert not self.empty()
        self.front = None

    def reset(self):
        assert self.empty()
        self.chunks.clear()
        self.resets += 1


def digital_tail():
    from speech import SpeechWindow
    tone = (.2 * np.sin(np.arange(512) * .16)).astype(np.float32)
    low = np.full(512, 2/32768, np.float32)
    loud = low.copy()
    loud[73] = -3/32768
    vad = LatchedDetector()
    win = SpeechWindow(vad)

    def send(block, n):
        for _ in range(n):
            win.feed(block)
            assert win.take() is None

    send(low, 17)
    assert not win.active and not vad.flushes
    for repeat in range(2):
        send(tone, 8)
        assert win.active
        send(low, 10)
        send(loud, 1)
        send(low, 10)
        assert win.active and vad.resets == repeat
        win.feed(low)
        if repeat:
            # A normal end queued on the very same frame has priority.
            vad.flush()
        pcm, tail = win.take()
        assert not win.active and tail == 0
        assert len(pcm) == (30 if repeat else 47) * 512
        assert win.take() is None and vad.resets == 1 and vad.flushes == repeat + 1
        if not repeat:
            assert win.onset.count == win.onset.through == 0 and win.ending == 'silence'
        else:
            assert win.ending == 'vad'
    vad = LatchedDetector()
    win = SpeechWindow(vad)
    send(tone, 1)
    send(low, 10)
    win.feed(low)
    assert win.take()[0].size == 512
    vad = LatchedDetector()
    win = SpeechWindow(vad, interpreting=True)
    send(tone, 10)
    send(low, 30)
    assert win.active and not vad.flushes
    assert win.take(packet_gap=True) and vad.flushes == vad.resets == 1
    class SlowEnd(LatchedDetector):
        def accept_waveform(self, block):
            super().accept_waveform(block)
            if len(self.chunks) == 22:
                assert not np.any(block)
                # Normal detector result, with two of the three lookahead
                # frames withheld as the model's own silence margin.
                self.front = SimpleNamespace(start=0, samples=np.concatenate(self.chunks[:-2]))
    vad = SlowEnd()
    win = SpeechWindow(vad)
    send(tone, 8)
    send(low, 10)
    win.feed(low)
    pcm, tail = win.take()
    assert len(pcm) == 20 * 512 and not np.any(pcm[-512:])
    assert not tail and not vad.flushes and vad.resets == 1
    assert not win.active and win.take() is None
    print("Digital tail, short burst, natural end priority, counters and interpreter isolation passed")


async def streaming_silence():
    # Keep sending 16 kHz frames. There is no missing-packet timeout here.
    for revoke in (False, True):
        seen, events, detector = [], [], LatchedDetector()
        wave = (9000 * np.sin(np.arange(512 * 8) * .16)).astype(np.int16)
        quiet = np.zeros(512 * 11, np.int16)
        inputs = [wave, quiet, wave, quiet]
        done = asyncio.Event()
        def recognized(pcm):
            seen.append(len(pcm))
            return "查库存", "zh"
        speech = SimpleNamespace(detector=lambda _: detector, recognize=recognized)
        p = Peer(SimpleNamespace(speech=speech, peers={}, clean=lambda t: t), None)
        def record(kind, **payload):
            events.append((kind, payload))
            if revoke and kind == "hearing":
                # The callback stands in for a permission event on the next loop tick.
                asyncio.get_running_loop().call_soon(p.on_message, '{"type":"mic","enabled":false}')
        async def audio():
            if not inputs:
                done.set()
                await asyncio.Event().wait()
            data = inputs.pop(0)
            frame = av.AudioFrame.from_ndarray(data[None, :], format='s16', layout='mono')
            frame.sample_rate = 16000
            return frame
        p.send = record
        p.on_message('{"type":"mic","enabled":true}')
        listen = asyncio.create_task(p.listen(SimpleNamespace(recv=audio)))
        try:
            await asyncio.wait_for(done.wait(), timeout=2)
            async with asyncio.timeout(2):
                while p.processing:
                    await asyncio.sleep(.001)
            delivered = [x for k,x in events if k == 'transcript']
            assert not p.in_voice and all(k != 'error' for k,_ in events)
            if revoke:
                assert not seen and not delivered and not detector.flushes
            else:
                assert detector.flushes == detector.resets == len(delivered) == 2
                assert seen == [512 * 19] * 2
                assert all(d['timing']['ending'] == 'silence' for d in delivered)
                assert all(d['timing']['tailMs'] == 0 and not d['timing']['idleMs'] for d in delivered)
        finally:
            listen.cancel()
            await asyncio.gather(listen, return_exceptions=True)
            await p.close()
    print("Continuous silent packets deliver two independent turns, revocation discards buffered input")


async def early_decode():
    from early_decode import EarlyDecode
    pcm = np.linspace(-.1, .1, 16000, dtype=np.float32)
    recorded = []

    def visit(samples, places):
        recorded.append((len(samples), places))
        return "怎么走", "zh", "primary"

    def tentative(available=True):
        early = EarlyDecode(None)
        early.window = SimpleNamespace(feed=lambda _: False, take=lambda: (pcm.copy(), 116), ending="vad")
        early.feed(pcm, True, True, 7, visit, (("服务台",),), available=available)
        return early

    assert not tentative(False).job
    early = tentative()
    task = early.job
    await task
    assert recorded == [(16000, ("服务台",))]
    # Any one changed sample, different length or epoch defeats reuse.
    changed = pcm.copy()
    changed[-1] += 1/32768
    assert early.claim(changed, 7) is None
    assert not early.job and not early.key
    assert tentative().claim(pcm[:-1], 7) is None
    assert tentative().claim(pcm, 8) is None
    early = tentative()
    ready = early.claim(pcm.copy(), 7)
    assert ready and await ready[0] == ("怎么走", "zh", "primary")
    assert early.claim(pcm, 7) is None
    early.feed(pcm, False, True, 7, visit, ((),), available=True)
    assert early.job is None  # at most once for an utterance
    timeout = tentative()
    await asyncio.sleep(.28)
    assert not timeout.job and not timeout.key
    assert timeout.claim(pcm, 7) is None
    p = Peer(SimpleNamespace(peers={}), None)
    p.mic, p.mic_epoch, p.early = True, 7, tentative()
    job = p.early
    p.on_message('{"type":"mic","enabled":false}')
    assert not job.key and not job.window and p.early is None
    p.early = tentative()
    job = p.early
    await p.close()
    assert not job.key and not job.window and p.early is None
    print("Early ASR: identical PCM only, no delivery, single use, expiry, revocation and close")


async def local_audio_prefetch():
    from peer import tune_local_audio

    def received(buf, order):
        emitted = []
        for i in order:
            frame = SimpleNamespace(sequence_number=(65532 + i) % 65536, timestamp=i * PACKET,
                                    marker=False, _data=bytes([i]))
            lost, ready = buf.add(frame)
            assert not lost
            emitted.extend((i, f.data[0]) for f in ready)
        return emitted

    def buffer(t):
        return getattr(t.receiver, "_RTCRtpReceiver__jitter_buffer")

    runtime = SimpleNamespace(peers={})
    with patch.dict("os.environ", LIVEX_LOCAL_AUDIO="1"):
        p = Peer(runtime, None, address="::ffff:127.0.0.1")
        q = Peer(runtime, None, address="192.168.1.15")
        try:
            assert p.local_audio and not q.local_audio
            video = q.pc.addTransceiver("video")
            fixed = buffer(video)
            for host in ("not-an-address", "192.168.1.1", None, "fe80::1"):
                assert not tune_local_audio(q.pc, host, None)
            assert not tune_local_audio(q.pc, "127.0.0.1", {"ice": {}})
            with patch.dict("os.environ", LIVEX_LOCAL_AUDIO="0"):
                assert not tune_local_audio(q.pc, "::1", None)
            with patch("peer.aiortc.__version__", "unverified"):
                assert not tune_local_audio(q.pc, "127.0.0.1", None)
            local, default = (buffer(peer.pc.getTransceivers()[0]) for peer in (p, q))
            assert local is not default and local.capacity == default.capacity == 16
            assert received(local, range(5)) == [(1, 0), (2, 1), (3, 2), (4, 3)]
            assert received(default, range(5)) == [(4, 0)]
            assert not tune_local_audio(q.pc, "::1", None)  # already receiving
            assert not tune_local_audio(p.pc, "127.0.0.1", None)
            # Duplicates, reordering and sequence wrap must not change samples.
            order = [6, 5, 7, 7, 9, 8, 10, 11]
            assert [v for _, v in received(local, order)] == list(range(4, 11))
            assert [v for _, v in received(default, order)] == list(range(1, 8))
            assert fixed is buffer(video)
        finally:
            await p.close()
            await q.close()
        other = Peer(runtime, None)
        try:
            video = other.pc.addTransceiver("video")
            fixed = buffer(video)
            assert tune_local_audio(other.pc, "::1", None)
            assert fixed is buffer(video)
        finally:
            await other.close()
    print("Verified direct loopback prefetch, LAN/TURN fallback, RTP reorder, wrap and duplicates")


async def verify():
    await local_audio_prefetch()
    await early_decode()
    digital_tail()
    await streaming_silence()
    await revoke_during_setup()
    await packet_gap()
    await audio_pacing()
    await audio_recovery()
    await pose_pacing()
    await segment_overlap()
    class FakeRuntime:
        peers = {}

    p = Peer(FakeRuntime(), None, products=["海风蓝牙音箱", "暖阳咖啡壶", "云杉靠垫", "云山靠垫"])
    sent = []
    class Channel:
        readyState = "open"

        def send(self, payload):
            item = json.loads(payload)
            sent.append((item.pop("type"), item))

    p.channel = Channel()

    def microphone(enabled=True, interpret=True):
        p.on_message(json.dumps({"type": "mic", "enabled": enabled, "interpret": interpret}))
        return p.mic_epoch

    try:
        first = microphone()
        p.transcribed("こんにちは。", "ja", first)
        assert not sent and p.prefix_timer
        p.transcribed("出口はどこですか？", "ja", first)
        assert sent.pop()[1]["text"] == "こんにちは、出口はどこですか？"
        p.transcribed("您好。", "zh", first)
        timer = p.prefix_timer
        microphone(False)
        assert timer.cancelled() and not p.prefix
        p.transcribed("过期语音", "zh", first)
        second = microphone()
        p.transcribed("안녕하세요.", "ko", second)
        p.flush_prefix(first)
        assert p.prefix and not sent
        p.transcribed("请问出口在哪？", "zh", second)
        assert sent.pop()[1]["text"] == "请问出口在哪？"
        # The Korean opening can contain repeated syllables in WebRTC audio.
        # Wait for the question without silently editing the recognition.
        for opening in ("안녕 하 세하세요.", "실례합례합니다.", "여보여보세요."):
            p.transcribed(opening, "ko", second)
            timer = p.prefix_timer
            assert not sent and timer
            p.transcribed("출구는 어디에 있나요?", "ko", second)
            assert timer.cancelled()
            assert sent.pop()[1]["text"] == opening[:-1] + " 출구는 어디에 있나요?"
        for question in ("안녕하세요 커피숍이 어디에 있나요?", "어디 어디 있나요?"):
            p.transcribed(question, "ko", second)
            assert sent.pop()[1]["text"] == question and not p.prefix
        p.transcribed("すみません。", "ja", second)
        await asyncio.sleep(0.98)
        assert sent.pop()[1]["text"] == "すみません。" and not p.prefix
        standard = microphone(interpret=False)
        p.transcribed("您好。", "zh", standard)
        assert sent.pop()[1]["text"] == "您好。" and not p.prefix
        p.transcribed("你。", "zh", standard)
        assert not sent and p.prefix_timer
        p.transcribed("1二登机口怎么走？", "zh", standard)
        assert sent.pop()[1]["text"] == "你，1二登机口怎么走？"
        p.transcribed("B.", "en", standard)
        p.transcribed("12登机口怎么走？", "zh", standard)
        assert sent.pop()[1]["text"] == "B 12登机口怎么走？"
        # Two cuts from the same question must not start a route while
        # the visitor is about to name the other gate.
        for left, lang, right, lang2 in (
            ("B12还是。", "zh", "1二、登机口。", "zh"),
            ("B12还是。", "zh", "十二登机口。", "zh"),
            ("Gate B12 or...", "en", "Gate A12?", "en"),
            ("Gate B12 or", "en", "十二登机口。", "zh"),
            ("Ｂ１２，还是？", "zh", "Gate A12", "en"),
            ("B，十二号登机口，或者……", "zh", "A 十二？", "zh"),
            ("十二，还是。", "zh", "B十二号登机口。", "zh"),
            ("应该是十二还是。", "zh", "B12登机口。", "zh"),
            ("要到18号登机口。", "zh", "还是C18登机口？", "zh"),
            ("12号登机口。", "zh", "还是C18登机口？", "zh"),
            ("第十四号登机口。", "zh", "还是A14？", "zh"),
            ("去三十七登机门。", "zh", "或者A29？", "zh"),
            ("别带我逗比。", "zh", "一2号登机口。", "zh"),
            ("请问第17号还是？", "zh", "D43 登机口", "zh"),
            ("第十七号，或者。", "zh", "C22 登机口", "zh"),
            ("请别带我道比。", "zh", "十二号登机口。", "zh"),
            ("不用带我倒诶。", "zh", "17 登机口。", "zh"),
            ("别帮我倒笔。", "zh", "十二号登机口。", "zh"),
            ("请别让，我到D。", "zh", "17登机口。", "zh"),
            ("不用带，我到。", "zh", "B12登机口。", "zh"),
            # No guessing which letter a syllable sounded like. Keep the
            # negative predicate attached to the rest of the destination.
            ("我不要去比。", "zh", "一二登机口。", "zh"),
            ("我不要去鼻。", "zh", "1二登机口。", "zh"),
            ("我不要去避。", "zh", "12登机口。", "zh"),
            ("我们不想去Ｂ。", "zh", "12", "en"),
            ("请别带我去。", "zh", "B12", "en"),
            ("我不要去。", "zh", "星巴克", "zh"),
        ):
            p.transcribed(left, lang, standard, {"tailMs": 180})
            wait = p.prefix_timer
            assert not sent and wait and p.prefix
            p.transcribed(right, lang2, standard, {"tailMs": 180})
            assert wait.cancelled() and not p.prefix
            kind, data = sent.pop()
            assert kind == "transcript" and data["timing"]["joined"]
            assert data["text"].endswith(right) and left[:3] in data["text"]
        p.transcribed("B12还是。", "zh", standard)
        p.flush_prefix(standard)
        assert sent.pop()[1]["text"] == "B12还是。" and not p.prefix
        p.transcribed("要到17号登机口。", "zh", standard)
        assert not sent and p.prefix_timer
        p.transcribed("查库存", "zh", standard)
        assert not p.prefix and sent.pop()[1]["text"] == "查库存"
        p.transcribed("到12号登机口。", "zh", standard, {"queueMs": 30, "decodeMs": 107})
        await asyncio.sleep(0.25)
        assert sent.pop()[1]["text"] == "到12号登机口。" and not p.prefix
        for text in ("B12登机口。", "去B十二登机口，走楼梯还是电梯？", "今天还是", "门店和",
                     "我不要去B12登机口。", "我不要去星巴克。", "不要走楼梯", "不要", "取消", "不去",
                     "请问今天还是", "鞋选42码还是", "去二楼还是", "别带我倒车去公园"):
            p.transcribed(text, "zh", standard)
            assert sent.pop()[1]["text"] == text and not p.prefix
        p.transcribed("别帮我买鞋", "zh", standard)
        assert sent.pop() == ("order_notice", {}) and not p.prefix
        p.transcribed("我不要去比。", "zh", standard)
        p.transcribed("帮我查库存", "zh", standard, {"tailMs": 180})
        _, current = sent.pop()
        assert not current["timing"]["joined"] and current["text"] == "帮我查库存" and not sent
        p.transcribed("我不要去比。", "zh", standard)
        p.flush_prefix(standard)
        assert sent.pop()[1]["text"] == "我不要去比。" and not p.prefix
        p.transcribed("B12还是。", "zh", standard)
        pending = p.prefix_timer
        microphone(False)
        assert pending.cancelled() and not p.prefix
        p.flush_prefix(standard)
        assert not sent
        standard = microphone(interpret=False)
        print("Unfinished gate choice and refusal, joined cuts, new topic, timeout and revocation passed")
        for first, raw in [
            ("B12号登机口怎么走？", "b 一百一十二号登机口怎么走"),
            ("B12登机口", "b百一十二登记口"),
            ("第12号登机口", "一百一十二号登机口"),
            ("X7登机门", "x 十七登机门"),
            ("E27登机口", "d 二十七登机口"),
            ("B21登机口", "不要去 b二十一登机口"),
            ("W47登机口", "w 四十七登机口还是 v四十七登机口"),
        ]:
            assert gate_conflict(first, raw)
        for first, raw in [
            ("B12号登机口", "b 十二号登机口"),
            ("A112号登机口", "a 一百一十二号登机口"),
            ("b，幺二登机口", "十二登机口"),
            ("我不要去B12登机口", "b 一百一十二登机口"),
            ("哪个登机口？", "b 十二登机口"),
            ("D36号登机门", "d三十六号登机门"),
        ]:
            assert not gate_conflict(first, raw)
        p.transcribed("B12还是。", "zh", standard)
        pending = p.prefix_timer
        p.transcribed("B12登机口。", "zh", standard, {"acoustic": "gate_review", "decodeMs": 126})
        assert pending.cancelled() and not p.prefix
        assert sent == [("error", {"reason": "gate", "timing": {"acoustic": "gate_review", "decodeMs": 126}})]
        sent.clear()
        p.transcribed("B12登机口。", "zh", standard-1, {"acoustic": "gate_review"})
        assert not sent
        p.transcribed("B12还是。", "zh", standard)
        pending = p.prefix_timer
        p.transcribed("第十二登机口怎么去？", "zh", standard, {"acoustic": "ordinal"})
        assert pending.cancelled() and not p.prefix and sent == [("error", {"reason": "gate"})]
        sent.clear()
        print("Conflicting gate readings stop before routing, clear prefixes and respect mic revocation")
        for heard, show in [
            ("B12登机口怎么去？", True), ("请问V 015号登机门在哪儿？", True),
            ("带我到B二号登机口。", True), ("请带我去 B2登机口。", True),
            ("B幺二登机门在哪？", True), ("B一二三四五登机口", False),
            ("B二一7登机口", False), ("B2", False), ("带我到B二还是D三登机口", False),
            ("12登机口怎么去？", False), ("不去B12登机口", False),
            ("B12还是B13登机口", False), ("查完库存去B12登机口", False),
            ("B12345登机口", False), ("B12登机口，电话13812345678", False),
        ]:
            p.transcribed(heard, "zh", standard, {"acoustic": "gate_review"})
            data = {"reason": "gate", "timing": {"acoustic": "gate_review"}}
            if show:
                data["draft"] = heard
            assert sent == [("error", data)]
            sent.clear()
        print("Disputed gate drafts are short, single and unchanged. No transcription submitted.")
        for term in ("是", "不", "好", "对", "停", "查库存", "手机"):
            p.transcribed(term, "zh", standard)
            assert sent.pop()[1]["text"] == term and not p.prefix
        p.transcribed("我", "zh", standard)
        p.flush_prefix(standard)
        assert sent.pop()[1]["text"] == "我"
        original_products = p.products
        p.products = ("连帽防风外套", "轻便运动外套")
        for cut in ("防风外套。", "Xqingbian Yu donong外套oXL的 Xqui.", "Xingbian Yu donong外套是 X Lmada Y Zhanga."):
            p.transcribed(cut, "zh", standard, {"acoustic": "primary"})
            assert sent.pop() == ("error", {"reason": "product"})
        for valid in ("我想知道这件外套的价格。", "这件外套XL码的库存", "外套在哪里试穿？"):
            p.transcribed(valid, "zh", standard, {"acoustic": "primary"})
            assert sent.pop()[0] == "transcript"
        unclear = "请查连帽防风外套M码的胸宽。"
        p.transcribed(unclear, "zh", standard, {"acoustic": "size_review"})
        kind, event = sent.pop()
        assert kind == "catalog_review" and event["text"] == unclear and event["sizeCheck"]
        assert not event.get("options") and not event.get("matched")
        p.transcribed("取消订单" + unclear, "zh", standard, {"acoustic": "size_review"})
        assert sent.pop() == ("order_notice", {})
        for term in ("胸宽", "衣长", "袖长", "后领到袖口", "成衣尺寸", "尺码表"):
            query = "连帽防风外套六XL码的" + term + "是多少？"
            p.transcribed(query, "zh", standard, {"acoustic": "primary"})
            assert len(sent) == 1
            kind, data = sent.pop()
            assert kind == "catalog_review" and data["text"] == query
            assert data["options"] == [data["matched"]] == ["连帽防风外套"]
        for query in ("不要买连帽防风外套，我只看袖长", "取消轻便运动外套的订单", "确认支付连帽防风外套"):
            p.transcribed(query, "zh", standard, {"acoustic": "primary"})
            assert sent.pop() == ("order_notice", {})
        for start, rest in [("轻便运动。", "外套M码的平铺胸宽。"), ("连帽防风外。", "套多少钱？"),
                            ("连帽防风外。", "套S码的衣长是多少？")]:
            p.transcribed(start, "zh", standard, {"acoustic": "primary"})
            wait = p.prefix_timer
            assert p.prefix and p.title_fragment and not sent
            p.transcribed(rest, "zh", standard, {"acoustic": "primary"})
            kind, card = sent.pop()
            assert wait.cancelled() and not p.prefix and not p.title_fragment
            assert kind == "catalog_review" and card["timing"]["joined"]
            assert card["text"] == start[:-1] + rest and len(card["options"]) == 1
        for tail in ("S码的衣长", "套SXL的库存。", "套和这款的价格。", "多少钱？", "套换货多少钱？"):
            p.transcribed("连帽防风外。", "zh", standard)
            p.transcribed(tail, "zh", standard)
            assert len(sent) == 1 and sent[0][0] in ("error", "order_notice") and not p.prefix, (tail, sent)
            sent.clear()
        p.transcribed("连帽防风外。", "zh", standard)
        p.flush_prefix(standard)
        assert sent.pop() == ("error", {"reason": "product"})
        p.transcribed("套S码的衣长。", "zh", standard)
        assert sent.pop() == ("error", {"reason": "product"})
        p.transcribed("轻便运动。", "zh", standard)
        p.transcribed("请去B12登机口。", "zh", standard)
        assert sent.pop()[1]["text"] == "请去B12登机口。" and not p.prefix
        p.products = original_products
        for word, method in [("查海风蓝牙音箱的价格。", "catalog"), ("暖阳咖啡壶还有库存吗？", "primary")]:
            p.transcribed(word, "zh", standard, {"acoustic": method})
            assert len(sent) == 1
            kind, data = sent.pop()
            assert kind == "catalog_review" and data["text"] == word
            assert data["options"] == [data["matched"]] and data["matched"] in word
        p.transcribed("请查云山靠垫的价格。", "zh", standard)
        kind, data = sent.pop()
        assert kind == "catalog_review" and data["matched"] == "云山靠垫"
        assert sorted(data["options"]) == sorted(["云山靠垫", "云杉靠垫"])
        uncertain = "查一下云山靠店的价格。"
        p.transcribed(uncertain, "zh", standard, {"acoustic": "homophone"})
        kind, data = sent.pop()
        assert kind == "catalog_review" and data["text"] == uncertain and data["bySound"]
        assert data["matched"] == "云山靠店" and data["matched"] not in data["options"]
        assert data["options"] == sorted(["云山靠垫", "云杉靠垫"])
        p.transcribed("查另一款的库存", "zh", standard, {"acoustic": "homophone"})
        assert sent.pop() == ("error", {"reason": "product"})
        p.transcribed("请", "zh", standard)
        p.transcribed(uncertain, "zh", standard, {"acoustic": "homophone"})
        assert sent.pop() == ("error", {"reason": "product"}) and not p.prefix
        for word in ("我不要买暖阳咖啡壶。", "我要买暖阳咖啡壶。", "确认支付暖阳咖啡壶。", "取消海风蓝牙音箱的订单",
                     "不用帮我买鞋，我还是去B12登机口。",
                     "我不买暖阳咖啡壶", "能不能换一个云杉靠垫？", "请取消云山靠垫。", "我没同意换云山靠垫"):
            p.transcribed(word, "zh", standard, {"acoustic": "primary"})
            assert sent.pop() == ("order_notice", {})
        for word in ("暖阳咖啡壶。", "好的然后那个海风蓝牙音箱。", "云杉靠垫和暖阳咖啡壶的价格。"):
            p.transcribed(word, "zh", standard, {"acoustic": "primary"})
            kind, data = sent.pop()
            assert kind == "catalog_review" and data["text"] == word and "matched" not in data
        p.transcribed("这个我要查" + "嗯"*36 + "海风蓝牙音箱的价格", "zh", standard)
        assert sent.pop() == ("error", {"reason": "product"})
        for word in ("42 码还有库存吗？", "我想买冬装，有什么推荐？", "其他门店的杯子多少钱？", "退款流程是什么？",
                     "暖阳咖啡壶如何退货？", "海风蓝牙音箱的支付方式有哪些？", "海风蓝牙音箱怎么重置？",
                     "带我去云杉靠垫的门店。", "介绍一下暖阳咖啡壶"):
            p.transcribed(word, "zh", standard, {"acoustic": "primary"})
            assert len(sent) == 1 and sent.pop()[0] == "transcript"
        # A title-only review has no accepted item. Block the next split
        # retail tail, while allowing an explicit new product or route.
        for tail in ("4XL码的衣长呢。", "42码还有库存吗？", "价格多少？"):
            p.transcribed("暖阳咖啡壶。", "zh", standard)
            kind, data = sent.pop()
            assert kind == "catalog_review" and not data.get("options")
            p.transcribed(tail, "zh", standard)
            assert sent.pop() == ("error", {"reason": "product"})
        p.transcribed("暖阳咖啡壶。", "zh", standard)
        assert sent.pop()[0] == "catalog_review"
        p.transcribed("查海风蓝牙音箱的价格。", "zh", standard)
        assert sent.pop()[0] == "catalog_review"
        p.transcribed("暖阳咖啡壶。", "zh", standard)
        assert sent.pop()[0] == "catalog_review"
        p.transcribed("B12登机口怎么走？", "zh", standard)
        assert sent.pop()[0] == "transcript"
        p.transcribed("暖阳咖啡壶。", "zh", standard)
        assert sent.pop()[0] == "catalog_review"
        p.catalog_tail_until = 0.
        p.transcribed("42码还有库存吗？", "zh", standard)
        assert sent.pop()[0] == "transcript"
        p.transcribed("不要去", "zh", standard)
        assert p.prefix
        p.transcribed("查海风蓝牙音箱的价格。", "zh", standard, {"acoustic": "catalog"})
        assert len(sent) == 1 and sent.pop()[0] == "error" and not p.prefix
        p.transcribed("请", "zh", standard)
        wait = p.prefix_timer
        microphone(False)
        assert wait.cancelled() and not p.prefix
        p.flush_prefix(standard)
        p.transcribed("查海风蓝牙音箱的价格。", "zh", standard, {"acoustic": "catalog"})
        assert not sent
        last = microphone()
        p.transcribed("실례합니다.", "ko", last)
        timer = p.prefix_timer
        await p.close()
        p.flush_prefix(last)
        p.transcribed("同一连接的迟到结果", "zh", last)
        assert timer.cancelled() and not sent
        print("Verified greeting merge, flush, source change, epoch, revocation and close")
    finally:
        await p.close()


asyncio.run(verify())
