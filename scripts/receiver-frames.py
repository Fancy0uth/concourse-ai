"""Decode the two known local WebRTC demos into an in-memory analysis pipe."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
import sys

import av
import cv2
import numpy as np


def read_streams(source, expected):
    assert __debug__ and source.name in ("lam_audio-rtc.webm", "lite_avatar-rtc.webm")
    assert not source.is_symlink() and 0 < source.stat().st_size < 16_000_000
    data = source.read_bytes()
    assert sha256(data).hexdigest() == expected
    video, audio, pts = [], [], []
    cv2.setNumThreads(1)
    with av.open(BytesIO(data)) as container:
        assert len(container.streams.audio) == len(container.streams.video) == 1
        assert container.streams.audio[0].codec_context.name == "opus"
        assert container.streams.video[0].codec_context.name == "vp8"
        for frame in container.decode():
            if frame.time is None:
                continue
            if isinstance(frame, av.AudioFrame):
                assert frame.sample_rate == 48000 and frame.format.name == "fltp"
                x = frame.to_ndarray().astype(np.float64).mean(axis=0)
                assert frame.samples == len(x) and len(pts) < 500
                pts.append(frame.time + np.arange(frame.samples) / 48000)
                audio.append(x)
            else:
                assert frame.width == 480 and frame.height == 620 and len(video) < 400
                # Lossless RGB transport only. No resized or exported image files.
                ok, png = cv2.imencode(
                    ".png", frame.to_ndarray(format="bgr24"), [cv2.IMWRITE_PNG_COMPRESSION, 1]
                )
                assert ok
                video.append((frame.time, png))
    assert 50 < len(video) < 400 and 15 < len(pts) < 500
    # MediaRecorder can timestamp multiple video frames at the same millisecond.
    assert all(a[0] <= b[0] for a, b in zip(video, video[1:]))
    samples, times = np.concatenate(audio), np.concatenate(pts)
    assert 2 < times[-1] - times[0] < 10
    index = np.argsort(times, kind="stable")
    return video, times[index], samples[index]


def windows(video, times, samples):
    def rms(t):
        i, j = np.searchsorted(times, [t - 1 / 60, t + 1 / 60])
        # Reject clipped boundaries or overlaid timestamps, do not pad to silence.
        if not 1280 <= j - i <= 1920:
            return None
        return round(float(np.sqrt(np.mean(samples[i:j] ** 2))), 8)

    return {
        "audioStart": round(times[0] * 1000, 3),
        "audioEnd": round(times[-1] * 1000, 3),
        "audioSamples": len(times),
        "pts": [round(t * 1000, 3) for t, _ in video],
        "windows": [[rms(t - lag / 30) for lag in range(-5, 6)] for t, _ in video],
    }


def emit(blob):
    sys.stdout.buffer.write(struct.pack(">I", len(blob)))
    sys.stdout.buffer.write(blob)


if __name__ == "__main__":
    images, clock, pcm = read_streams(Path(sys.argv[1]), sys.argv[2])
    emit(json.dumps(windows(images, clock, pcm), separators=(",", ":")).encode("ascii"))
    for _, compressed in images:
        emit(compressed.tobytes())
