"""Normalize an approved instructional clip. No original file, path or metadata is retained."""
import io
import sys
from fractions import Fraction

import av


def convert(data):
    if data.startswith(b'\x1aE\xdf\xa3'):
        kind = 'matroska'
    elif data[4:8] == b'ftyp':
        kind = 'mov'
    else:
        raise ValueError()
    buf = io.BytesIO()
    with av.open(io.BytesIO(data), mode='r', format=kind,
                 options={'protocol_whitelist': 'pipe', 'enable_drefs': '0',
                          'use_absolute_path': '0'}) as src:
        if len(src.streams.video) != 1 or len(src.streams.audio) > 1 or len(src.streams) > 3:
            raise ValueError()
        v = src.streams.video[0]
        sound = src.streams.audio[0] if src.streams.audio else None
        if v.codec_context.name not in ('h264', 'vp8', 'vp9') or not 16 <= v.width <= 1920 or not 16 <= v.height <= 1920:
            raise ValueError()
        if v.width * v.height > 2073600 or (src.duration or 0) > 46000000:
            raise ValueError()
        if sound and (sound.codec_context.name not in ('aac', 'vorbis', 'opus')
                      or sound.codec_context.channels > 2 or sound.codec_context.sample_rate > 96000):
            raise ValueError()
        v.thread_count = 2
        with av.open(buf, 'w', format='webm') as dst:
            out = dst.add_stream('libvpx', rate=15)
            ratio = min(1, 720 / max(v.width, v.height))
            out.width = max(2, int(v.width * ratio) // 2 * 2)
            out.height = max(2, int(v.height * ratio) // 2 * 2)
            out.pix_fmt = 'yuv420p'
            out.bit_rate = 850000
            out.thread_count = 2
            out.options = {'deadline': 'realtime', 'cpu-used': '5'}
            if sound:
                voice = dst.add_stream('libopus', rate=48000)
                voice.layout = 'mono'
                voice.bit_rate = 48000
                resample = av.AudioResampler(format='s16', layout='mono', rate=48000)
            last = -1
            samples = frames = 0
            first = None
            for frame in src.decode(*([v, sound] if sound else [v])):
                if buf.tell() > 12 * 1024 * 1024:
                    raise ValueError()
                if isinstance(frame, av.VideoFrame):
                    frames += 1
                    if frames > 3000 or frame.time is None or (frame.width, frame.height) != (v.width, v.height):
                        raise ValueError()
                    if first is None:
                        first = frame.time
                    pts = round((frame.time - first) * 15)
                    if pts >= 675 or pts < 0:
                        raise ValueError()
                    if pts <= last:
                        continue
                    last = pts
                    converted = frame.reformat(width=out.width, height=out.height, format='yuv420p')
                    converted.pts, converted.time_base = pts, Fraction(1, 15)
                    dst.mux(out.encode(converted))
                else:
                    for converted in resample.resample(frame):
                        converted.pts, converted.time_base = samples, Fraction(1, 48000)
                        samples += converted.samples
                        if samples > 48000 * 46:
                            raise ValueError()
                        dst.mux(voice.encode(converted))
            if last < 1:
                raise ValueError()
            dst.mux(out.encode(None))
            if sound:
                for converted in resample.resample(None):
                    converted.pts, converted.time_base = samples, Fraction(1, 48000)
                    samples += converted.samples
                    dst.mux(voice.encode(converted))
                dst.mux(voice.encode(None))
    return buf.getvalue()


if __name__ == '__main__':
    try:
        output = convert(sys.stdin.buffer.read(12 * 1024 * 1024 + 1))
        if not 0 < len(output) <= 12 * 1024 * 1024:
            raise ValueError()
        sys.stdout.buffer.write(output)
    except Exception:
        sys.exit(1)
