"""Offline, synthetic voice only, compare a pinned previous renderer on identical poses."""
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from hashlib import sha256
import gc
import importlib.util
import json
import os
from pathlib import Path
import sys

import av
import cv2
import numpy as np
import soundfile as sf

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "media"))
from rig import FEATURES, LamPose, Portrait, FPS, geometry
from expression import controls, blink_envelope, gaze, prosody
from face_blend import speech_mix
from speech import RATE
from wardrobe import GUIDES, Look

RUNTIME = Path(os.environ["LIVEX_RUNTIME"]).resolve()
OUT = Path(os.environ.get("LIVEX_EVIDENCE", RUNTIME / "quality-probe")).resolve()
assert not OUT.is_relative_to(PROJECT), "Choose a directory outside the app"
OUT.mkdir(exist_ok=True, parents=True)
PINNED = {
    "avatar.py": "90577a70da95d87d4ae1b056b77c8ec96c192e8bfaf34a1afc84a76fc9877d2f",
    "guides.json": "da9812aa602106598f79e8ae6e7a44c12d4604647d837ab4d3415e76f01939ad",
    "rig.py": "dbcf0a9915af30d2a992c234c72c3316e51a84570f8fd252b5c44651d7b95e58",
    "wardrobe.py": "6f091752668ac07589620e7be2340636bfa729692dbe66164c61a272d04de067",
}
FIXTURES = {
    "manual": "8eb158113e190862d8a0de256ca9bff2775a8c25234e683052333c198262d162",
    "gate": "e585c0fc74328b5d3d47eb677863161f2be866e03e22650d9097eb71f1983c6c",
    "lounge": "1d75eea72b9c46037f8580f60727d9e2c6b360d062a0ae1884aed063e6fd27ef",
}
HAS_OLD = bool(os.getenv("LIVEX_BASELINE"))
MODELS = RUNTIME / "models"


def legacy(name):
    """Load only the frozen v2.4 implementation in this explicit test process."""
    folder = Path(os.environ["LIVEX_BASELINE"]).resolve() / "media"
    for filename, digest in PINNED.items():
        source = folder / filename
        if source.is_symlink() or sha256(source.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Expected a byte-identical v2.4 source for {filename}")
    path = folder / (name+".py")
    spec = importlib.util.spec_from_file_location("old_"+name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def synthetic():
    if os.getenv("LIVEX_TEST_VOICE"):
        folder = Path(os.environ["LIVEX_TEST_VOICE"]).resolve()
        parts = []
        for name, digest in FIXTURES.items():
            file = folder/(name+".wav")
            assert sha256(file.read_bytes()).hexdigest() == digest
            data, sr = sf.read(file, dtype="float32")
            assert sr == RATE and data.ndim == 1
            parts.append(np.pad(data, (4200, 9600)))
    else:
        from speech import Speech
        engine = Speech(MODELS)
        parts = [np.pad(engine.synthesize(s, 'zh'), (4200, 9600)) for s in
                 ["请问服务台在哪里？", "出发前请检查随身物品。", "祝您旅途愉快。"]]
    return np.ascontiguousarray(np.concatenate(parts), dtype=np.float32)


def put(path, frame):
    if not cv2.imwrite(str(OUT/path), frame):
        raise OSError("Unable to save probe")


def compare_video(stem, pcm, pairs):
    """A local review file. Left = old, right = new. No connection to a publisher."""
    dest = OUT/(stem+".mp4")
    samples = 0
    with av.open(str(dest), 'w', options={"movflags": "faststart"}) as output:
        pictures = output.add_stream("libx264", rate=FPS)
        pictures.width, pictures.height = 960, 660
        pictures.pix_fmt = "yuv420p"
        pictures.options = {"crf": "15", "threads": "3", "preset": "veryfast"}
        audio = output.add_stream("aac", rate=RATE)
        audio.layout = "mono"
        audio.bit_rate = 64000
        for i, (a, b) in enumerate(pairs):
            image = np.zeros((660, 960, 3), np.uint8)
            image[:620] = np.hstack((a, b))
            image[620:] = (42, 30, 21)
            for x, label in [(20, "LiveX   /   2.4"), (500, "LiveX   /   2.6")]:
                cv2.putText(image, label, (x, 646), cv2.FONT_HERSHEY_SIMPLEX, .55, (236, 245, 242), 1, cv2.LINE_AA)
            if i == round(.97*FPS):
                put(stem+".png", image)
            frame = av.VideoFrame.from_ndarray(image, format="bgr24")
            frame.pts = i
            frame.time_base = Fraction(1, FPS)
            for packet in pictures.encode(frame):
                output.mux(packet)
            while samples < (i+1)*RATE/FPS and samples < len(pcm):
                chunk = pcm[None, samples:samples+1024]
                voice = av.AudioFrame.from_ndarray(chunk, format="fltp", layout="mono")
                voice.sample_rate = RATE
                voice.pts = samples
                voice.time_base = Fraction(1, RATE)
                for packet in audio.encode(voice):
                    output.mux(packet)
                samples += chunk.shape[-1]
        for stream in (pictures, audio):
            for packet in stream.encode():
                output.mux(packet)
    assert samples == len(pcm)
    with av.open(str(dest)) as movie:
        pts = [float(f.time) for f in movie.decode(video=0)]
    with av.open(str(dest)) as movie:
        sounds = [f.to_ndarray() for f in movie.decode(audio=0)]
    assert len(pts) == round(len(pcm)*FPS/RATE)
    assert np.allclose(np.diff(pts), 1/FPS, atol=.0001)
    assert np.max(np.abs(np.concatenate(sounds, axis=1))) > .02
    return dict(file=dest.name, frames=len(pts), audioSamples=len(pcm), fps=FPS,
                durationDeltaMs=round(1000*abs(len(pts)/FPS-len(pcm)/RATE), 3),
                sha256=sha256(dest.read_bytes()).hexdigest())


def mae(a, b):
    return float(np.mean(cv2.absdiff(a, b)))


def portrait_checks(live):
    """Keep authored shape, gaze, accessory shadows and GL lifetimes covered."""
    assert FEATURES.keys() == GUIDES.keys() and len(set(FEATURES.values())) == len(GUIDES)
    awake = [controls(i, None) for i in range(30*FPS)]
    # Compare in the local optical frame after removing authored saccades.
    # With the vertex shader's Y rotation, positive yaw requires negative X.
    yaw = np.array([row['rotation'][1] for row in awake])
    fixed = np.array([row['eyes'][2]-gaze(i)[0] for i, row in enumerate(awake)])
    turns = np.abs(yaw) >= .045
    assert turns.any() and np.all(yaw[turns]*fixed[turns] < 0)
    assert np.max(np.abs(fixed)) < .02
    shadows = {}
    for guide in GUIDES:
        verts, ids = geometry(guide)
        assert np.isfinite(verts).all() and 0 <= ids.min() < ids.max() < len(verts)
        weights = verts[verts[:, 9] == 1, 10:12]
        assert 0 <= weights.min() < .001 and .25 < weights.max() <= 1.00001
        shadows[guide] = round(float(np.mean(weights)), 5)
    guide = 'lan'
    before = live.draw(12, None, guide)
    look = Look(dict(base=guide, hair='#322342', jacket='#118871', trim='#25436a',
                     accent='#cae361', glasses='ink', uniform='headset'))
    try:
        altered = live.draw(12, None, guide, look=look)
        assert mae(before, altered) > 1.
        assert np.array_equal(before, live.draw(12, None, guide))
    finally:
        live.discard(look)
    assert look not in live.variants and look.settings is None
    try:
        live.draw(12, None, guide, look=look)
    except ValueError:
        pass
    else:
        raise AssertionError('discarded appearance was reused')
    return dict(profiles=len(FEATURES), opposingTurns=int(turns.sum()), shadeMean=shadows,
                appearanceDiscarded=True)


def check_gl(pcm):
    model = LamPose(MODELS)
    raw = model(pcm)
    sequence = list(model.perform(pcm))
    motion = sequence[-1]
    assert motion.shape == (len(raw), 56) and np.isfinite(motion).all()
    assert np.array_equal(motion[:, :52], raw)
    for i, prefix in enumerate(sequence):
        assert np.array_equal(prefix[:(i+1)*48], motion[:(i+1)*48])
    # Audit the face controls in isolation, independently of pixels.
    assert not np.any(prosody(np.zeros(RATE, "f4"), FPS, RATE))
    assert not np.any(speech_mix(np.zeros(RATE, "f4"), FPS))
    assert all(controls(i, None)["mouth"][0] == 0 for i in range(301))
    changes = np.diff([blink_envelope(i) > .88 for i in range(30*FPS)])
    blinks = np.flatnonzero(changes)[::2]
    assert 4 <= len(blinks) <= 12 and len(set(np.diff(blinks))) > 1
    gesture = [controls(i, v) for i, v in enumerate(motion)]
    openings = np.array([x["mouth"][0] for x in gesture])
    assert np.max(openings) > .27
    assert float(np.max(openings[motion[:, 52] < .01], initial=0)) <= .01
    assert float(np.std(motion[:, 55])) > .03
    head = np.array([x["rotation"] for x in gesture])
    steps = np.abs(np.diff(head, axis=0))
    assert np.max(steps) < .055
    body = [(list(x["mouth"]) + list(x["eyes"]) + list(x["brows"])) for x in gesture]
    assert np.isfinite(body).all()
    stats = dict(frames=len(raw), originalWeights=52, originalIdentical=True, prefixCount=len(sequence),
                 controlTracks=4, maxOpen=round(float(openings.max()), 4),
                 pitchStd=round(float(np.std(motion[:, 54])), 4), beatStd=round(float(np.std(motion[:, 55])), 4),
                 maxAngleStepDeg=round(float(np.degrees(steps.max())), 4), blinkFrames30s=blinks.tolist())
    if HAS_OLD:
        current = sys.modules['wardrobe']
        try:
            sys.modules['wardrobe'] = legacy('wardrobe')
            old = legacy('rig')
        finally:
            sys.modules['wardrobe'] = current
        assert np.array_equal(raw, old.LamPose(MODELS)(pcm))
    with ThreadPoolExecutor(1) as worker:
        if HAS_OLD:
            baseline = worker.submit(old.Portrait).result()
            a = worker.submit(baseline.draw, 12, None).result()
            b = worker.submit(baseline.draw, 192, None).result()
            stats["oldIdle6sMAE"] = mae(a, b)
        live = Portrait()
        stats['portraits'] = portrait_checks(live)
        stills, deltas = [], {}
        for guide in GUIDES:
            still = live.draw(12, None, guide)
            focus = live.draw(12, None, guide, False, None, 1.)
            assert np.array_equal(still, live.draw(12, None, guide))
            deltas[guide] = round(mae(still, focus), 4)
            assert deltas[guide] > .5
            stills.append(cv2.resize(still, (264, 341), interpolation=cv2.INTER_AREA))
        put('portrait-lineup.png', np.vstack([np.hstack(stills[i:i+4]) for i in range(0, 12, 4)]))
        stats["listenMAE"] = deltas
        stats["idle6sMAE"] = round(mae(live.draw(12, None), live.draw(192, None)), 3)
        assert stats["idle6sMAE"] > 1.
        if HAS_OLD:
            def pairs():
                for i, row in enumerate(motion):
                    yield worker.submit(baseline.draw, i, raw[i]).result(), live.draw(i, row)
            stats["compare"] = compare_video('portrait-compare', pcm, pairs())
    return stats


def check_lite(pcm):
    from avatar import Avatar
    from tempfile import TemporaryDirectory
    # The reference is installed separately. Never fetch or export it to a channel.
    if HAS_OLD:
        assert os.environ.get("LIVEX_DEVICE") == "cpu"
    with TemporaryDirectory(prefix="livex-pair-") as tmp:
        if HAS_OLD:
            before = legacy("avatar").Avatar(MODELS)
            previous = before.pose(pcm)
            idle_old = np.mean([mae(before.frame(i), b) for i,b in enumerate(before.backgrounds)])
            for i, v in enumerate(previous):
                assert cv2.imwrite(str(Path(tmp)/f"{i}.png"), before.frame(i, v))
            del before
            gc.collect()
        now = Avatar(MODELS)
        timeline = list(now.pose.perform(pcm))
        motion = timeline[-1]
        assert motion.shape == (round(len(pcm)*FPS/RATE), 33)
        assert np.isfinite(motion).all()
        if len(motion) >= 48:
            assert len(timeline) >= 2 and len(timeline[0]) == 8
        for first, later in zip(timeline, timeline[1:]):
            assert len(first) < len(later)
            assert np.array_equal(first[:, 32], motion[:len(first), 32])
            assert np.max(np.abs(first[:, :32] - motion[:len(first), :32])) < .01
        assert np.allclose(now.pose(pcm), motion[:, :32], atol=1e-6)
        assert motion[0, 32] == 0. and motion[-1, 32] == 0.
        assert np.min(motion[:,32]) >= 0 and np.max(motion[:,32]) == 1.
        assert all(np.array_equal(now.frame(i), bg) for i,bg in enumerate(now.backgrounds))
        if HAS_OLD:
            assert np.allclose(previous, motion[:,:32], atol=1e-6)
        top, bottom, left, right = now.box
        outside, inside, old_outer, old_inner = [], [], [], []
        texture, old_texture = [], []
        def capture():
            for i, v in enumerate(motion):
                end = len(now.backgrounds)-1
                idx = end-abs(end-i%(2*end))
                original, frame = now.backgrounds[idx], now.frame(i, v)
                delta = cv2.absdiff(frame, original)
                if v[32] == 0.:
                    assert not np.any(delta)
                a = now.blends[idx].alpha[...,0]
                change = delta[top:bottom,left:right]
                assert not np.any(change[a == 0])
                assert np.sum(delta) == np.sum(change)
                old = cv2.imread(str(Path(tmp)/f"{i}.png")) if HAS_OLD else None
                if v[32] >= .999:
                    outer = a < .1
                    core = a > .99
                    def metrics(pic, external, centre, sharp):
                        crop = pic[top:bottom,left:right]
                        gap = cv2.absdiff(crop, original[top:bottom,left:right])
                        external.append(float(np.mean(gap[outer])))
                        centre.append(float(np.mean(gap[core])))
                        y = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
                        sharp.append(float(cv2.Laplacian(y,cv2.CV_32F)[core].var()))
                    metrics(frame, outside, inside, texture)
                    if HAS_OLD:
                        metrics(old, old_outer, old_inner, old_texture)
                yield old, frame
        stats = dict(frames=len(motion), sourceFrames=len(now.backgrounds), idleMAE=0., outsideMaskMax=0,
                     prefixFrames=list(map(len, timeline)),
                     prefixMaxDelta=max(float(np.max(np.abs(p-motion[:len(p)]))) for p in timeline))
        if HAS_OLD:
            stats["compare"] = compare_video("lite-compare", pcm, capture())
        else:
            for _ in capture():
                pass
        avg = lambda a: round(float(np.mean(a)), 5)
        assert len(inside)>20 and avg(inside)>1.
        stats.update(spokenFrames=len(inside), outerMAE=avg(outside), coreMAE=avg(inside),
                     coreLaplacianVariance=avg(texture))
        if HAS_OLD:
            stats.update(oldIdleMAE=round(float(idle_old), 5), originalIdentical=True,
                         oldOuterMAE=avg(old_outer), oldCoreMAE=avg(old_inner),
                         oldCoreLaplacianVariance=avg(old_texture))
            assert stats["outerMAE"] < .2*stats["oldOuterMAE"]
            assert .82*stats["oldCoreMAE"] <= stats["coreMAE"] <= 1.34*stats["oldCoreMAE"]
        return stats


if __name__ == "__main__":
    cv2.setNumThreads(1)
    waveform = synthetic()
    data = dict(synthetic=True, pinnedBaseline=HAS_OLD, inputSha256=sha256(waveform.tobytes()).hexdigest(),
                hz=RATE, seconds=round(len(waveform)/RATE, 3), lam=check_gl(waveform))
    print("LAM", data["lam"], flush=True)
    if "--lite" in sys.argv:
        data["lite"] = check_lite(waveform)
        print("Lite", data["lite"], flush=True)
    (OUT/"presence.json").write_text(json.dumps(data, indent=2, ensure_ascii=False), "utf-8")
    print("Verified acoustic gestures, motion timing, idle and listening")
