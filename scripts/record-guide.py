"""Mux the isolated headless Chromium tab with its Web Audio mix for review."""
import json
from fractions import Fraction
from pathlib import Path
import sys

import av
import numpy as np


def record(folder: Path, output: Path):
    meta = json.loads((folder / "frames.json").read_text(encoding="utf-8"))
    clock = np.asarray(meta["frames"], dtype=np.int64) - meta["start"]
    # Chrome can deliver compressed frames out of capture order. Preserve
    # their original presentation times and map back to the matching file.
    order = np.argsort(clock, kind="stable")
    clock = clock[order]
    rate = 48000
    with av.open(str(folder / "mix.webm")) as capture:
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=rate)
        pcm = [x.to_ndarray()[0] for frame in capture.decode(audio=0) for x in resampler.resample(frame)]
        pcm.extend(x.to_ndarray()[0] for x in resampler.resample(None))
    samples = np.concatenate(pcm)
    duration = len(samples) / rate
    assert abs(duration * 1000 - clock[-1]) < 1800, (duration, clock[-1])
    turns = meta["turns"]
    for turn in turns:
        first = round(turn["playing"] * rate / 1000)
        last = round(turn["end"] * rate / 1000)
        reply = samples[first:last]
        turn["outputRms"] = round(float(np.sqrt(np.mean(reply ** 2))), 5)
        assert turn["outputRms"] > 0.002, turn
        if turn.get("spoken", turn["name"] != "scan"):
            prompt = samples[round(turn["at"] * rate / 1000):first]
            turn["inputRms"] = round(float(np.sqrt(np.mean(prompt ** 2))), 5)
            assert turn["inputRms"] > 0.002, turn
    stem = "m4-conversation" if meta.get("workspace") else "guide-webrtc"
    dest = output / (stem + ".mp4")
    fps = 30
    decoder = av.CodecContext.create("mjpeg", "r")
    with av.open(str(dest), "w", options={"movflags": "faststart"}) as movie:
        video = movie.add_stream("libx264", rate=fps)
        video.width, video.height = 1440, 900
        video.pix_fmt = "yuv420p"
        video.options = {"crf": "17", "preset": "veryfast", "threads": "4"}
        audio = movie.add_stream("aac", rate=rate)
        audio.layout = "mono"
        audio.bit_rate = 128000
        prev = -1
        audio_at = 0
        frames = round(duration * fps)
        for n in range(frames):
            pos = max(0, int(np.searchsorted(clock, n * 1000 / fps, side="right")) - 1)
            if pos != prev:
                (picture,) = decoder.decode(av.Packet((folder / f"{order[pos]}.jpg").read_bytes()))
                assert (picture.width, picture.height) == (video.width, video.height)
                pixels = picture.reformat(format="yuv420p")
                # The source screenshots are all JPEG intra frames. Let x264
                # choose its own keyframes for efficient playback and seeking.
                pixels.pict_type = av.video.frame.PictureType.NONE
                prev = pos
            pixels.pts = n
            pixels.time_base = Fraction(1, fps)
            for packet in video.encode(pixels):
                movie.mux(packet)
            while audio_at < (n + 1) * rate / fps and audio_at < len(samples):
                block = samples[None, audio_at:audio_at + 1024]
                frame = av.AudioFrame.from_ndarray(block, format="fltp", layout="mono")
                frame.pts = audio_at
                frame.sample_rate = rate
                frame.time_base = Fraction(1, rate)
                for packet in audio.encode(frame):
                    movie.mux(packet)
                audio_at += frame.samples
        for stream in (video, audio):
            for packet in stream.encode(None):
                movie.mux(packet)
    with av.open(str(dest)) as movie:
        assert len(movie.streams.video) == len(movie.streams.audio) == 1
        assert abs(movie.duration / av.time_base - duration) < 0.15
        decoded = [f.key_frame for f in movie.decode(video=0)]
        assert len(decoded) == frames and sum(decoded) < frames // 2
    report = {"source": "isolated Chrome tab", "input": "synthetic microphone + staff API" if meta.get("workspace") else "synthetic microphone + button",
              "durationSeconds": round(duration, 3), "capturedFrames": len(clock), "encodedFrames": frames, "turns": turns}
    (output / (stem + ".json")).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(dest, round(duration, 2), "seconds", len(clock), "captured frames", frames, "decoded frames")


if __name__ == "__main__":
    record(Path(sys.argv[1]), Path(sys.argv[2]))
