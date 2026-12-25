"""LiveX streaming adapter for HumanAIGC LiteAvatar (MIT, see THIRD_PARTY.md).

Use the upstream SANM module from the pinned checkout. Only the encoder is
needed. Keep the official weights and reference performer outside the app.
"""
import os
from pathlib import Path
import sys
from threading import Lock

import cv2
import numpy as np
import onnxruntime as ort
from scipy import signal
import torch
import torch.nn.functional as F
import yaml

from speech import RATE
from face_blend import FaceBlend, speech_mix

FPS = 30
WIDTH, HEIGHT = 480, 620


def repo_path():
    local = Path(os.getenv("LIVEX_RUNTIME", ".")) / "lite-avatar"
    default = local if local.is_dir() else Path.home() / ".x-repo/github.com/HumanAIGC/lite-avatar"
    return Path(os.environ.get("LIVEX_LITE_REPO", default)).resolve()


class AudioToPose:
    def __init__(self, root, repo, device):
        sys.path.insert(0, str(repo))
        from funasr_local.models.encoder.sanm_encoder import SANMEncoder
        from funasr_local.models.frontend.wav_frontend import WavFrontend

        folder = next((repo / "weights").glob("speech_paraformer-*"))
        conf = yaml.safe_load((folder / "config.yaml").read_text(encoding="utf-8"))
        self.frontend = WavFrontend(cmvn_file=str(folder / "am.mvn"), dither=0.0,
                                    **conf["frontend_conf"]).eval()
        self.device = device
        self.encoder = SANMEncoder(input_size=560, **conf["encoder_conf"])
        params = torch.load(root / "model.pb", map_location="cpu", weights_only=True)
        self.encoder.load_state_dict({k[8:]: v for k, v in params.items() if k.startswith("encoder.")})
        self.encoder.eval().to(device)
        del params
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 3
        opts.inter_op_num_threads = 1
        self.mouth = ort.InferenceSession(str(root / "model_1.onnx"), opts,
                                          providers=["CPUExecutionProvider"])
        self.lock = Lock()

    @torch.inference_mode()
    def _features(self, pcm, count):
        signal_16k = np.pad(pcm, (0, max(0, RATE - len(pcm)))).astype(np.float32, copy=False)
        with self.lock:
            x, lengths = self.frontend(torch.from_numpy(signal_16k)[None], torch.tensor([len(signal_16k)]))
            (_, hidden), _, _ = self.encoder(x.to(self.device), lengths.to(self.device))
            states = torch.cat(hidden, dim=0).transpose(1, 2)
            feats = F.interpolate(states, size=count, mode="linear", align_corners=True)
            return feats.permute(2, 0, 1).contiguous().cpu().numpy()

    def _windows(self, pcm, *, progressive):
        frames = max(1, round(len(pcm) * FPS / RATE))
        count = max(FPS, frames)
        feats = self._features(pcm, count)
        poses = np.zeros((count, 32), dtype=np.float32)
        weights = np.zeros((count, 1), dtype=np.float32)
        ramp = np.minimum(np.arange(1, FPS + 1), np.arange(FPS, 0, -1)).clip(1, 7)[:, None]
        b, a = signal.butter(4, 10, fs=FPS)
        starts = [*range(0, count - FPS, 18), count - FPS]
        for i, start in enumerate(starts):
            span = slice(start, start + FPS)
            # Do not hold a model lock across a yield. Cancellation or a
            # slow peer must not block the next person's pose prediction.
            with self.lock:
                values = self.mouth.run(["output"], {
                    "input_au": feats[None, span],
                    "input_ph": np.zeros((1, FPS, 2), dtype=np.float32),
                    "input_sp": np.array([2], dtype=np.int64),
                    "w": np.array(1.0, dtype=np.float32),
                })[0][0]
            poses[span] += values * ramp
            weights[span] += ramp
            last = i + 1 == len(starts)
            if not last and (not progressive or starts[i+1] - start < 18):
                continue
            # The first 18 frames are outside the next window. Keep ten
            # more as filter lookahead. Publish only a small playable
            # prefix, then replace it with the exact full crossfade.
            end = start + FPS
            ready = frames if last else start + 8
            smooth = signal.filtfilt(b, a, poses[:end] / weights[:end], axis=0, padtype=None)
            yield smooth[:ready].astype(np.float32)

    def __call__(self, pcm):
        return next(self._windows(pcm, progressive=False))

    def perform(self, pcm):
        # Gain is calculated once over the whole signal. A prefix must
        # not be treated like the end of an utterance and faded out.
        gain = speech_mix(pcm, max(1, round(len(pcm) * FPS / RATE)))
        for poses in self._windows(pcm, progressive=True):
            yield np.column_stack((poses, gain[:len(poses)]))


class Avatar:
    @torch.inference_mode()
    def __init__(self, root: Path):
        self.device = os.environ.get("LIVEX_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
        # Configure before loading the model and starting frame workers.
        # Leave capacity for ASR, synthesis, capture and the video codec.
        cpus = getattr(os, "process_cpu_count", os.cpu_count)() or 4
        threads = 8 if self.device == "cpu" and cpus >= 16 else 4
        torch.set_num_threads(min(cpus, threads))
        cv2.setNumThreads(1)
        self.pose = AudioToPose(root, repo_path(), self.device)
        self.lock = Lock()
        src = root / "avatar/preload"
        self.neutral = np.load(src / "neutral_pose.npy").astype(np.float32)
        self.generator = torch.jit.load(str(src / "net_decode.pt"), map_location="cpu").eval().to(self.device)
        encoder = torch.jit.load(str(src / "net_encode.pt"), map_location="cpu").eval().to(self.device)
        video = cv2.VideoCapture(str(src / "bg_video.mp4"))
        self.backgrounds, self.references, self.blends = [], [], []
        y1, y2, x1, x2 = map(int, (src / "face_box.txt").read_text().split())
        try:
            for idx in range(150):
                ok, frame = video.read()
                if not ok:
                    break
                if idx == 0:
                    width = frame.shape[1]
                    height = min(round(HEIGHT * width / WIDTH), frame.shape[0])
                    self.box = (round(y1 * HEIGHT / height), round(y2 * HEIGHT / height),
                                round(x1 * WIDTH / width), round(x2 * WIDTH / width))
                    t, b, l, r = self.box
                self.backgrounds.append(cv2.resize(frame[:height], (WIDTH, HEIGHT), interpolation=cv2.INTER_AREA))
                ref = cv2.imread(str(src / f"ref_frames/ref_{idx:05}.jpg"))
                ref = cv2.cvtColor(cv2.resize(ref, (384, 384)), cv2.COLOR_BGR2RGB)
                batch = torch.from_numpy(ref).permute(2, 0, 1).contiguous()[None].to(self.device)
                self.references.append(encoder(batch.float() / 127.5 - 1))
                self.blends.append(FaceBlend(self.backgrounds[-1][t:b, l:r]))
        finally:
            video.release()
        if len(self.references) < 2:
            raise ValueError("Invalid LiteAvatar reference video")
        self.pose(np.zeros(RATE, dtype=np.float32))
        self._render(0, self.neutral)
        if self.device.startswith("cuda"):
            # TorchScript profiles on call one and builds the optimized graph on
            # call two. Finish both before the first WebRTC expression arrives.
            self._render(1, self.neutral)

    @torch.inference_mode()
    def _render(self, idx, pose):
        gain = float(pose[32]) if len(pose) == 33 else 1.
        if gain <= 0.:
            return self.backgrounds[idx]
        out = self.generator(self.references[idx], torch.from_numpy(pose[:32])[None].to(self.device))
        rgb = ((out[0].permute(1, 2, 0) + 1) * 127.5).clamp(0, 255).byte().cpu().numpy()
        frame = self.backgrounds[idx].copy()
        t, b, l, r = self.box
        frame[t:b, l:r] = self.blends[idx].apply(frame[t:b, l:r], cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), gain)
        return frame

    def frame(self, pos, pose=None):
        last = len(self.references) - 1
        idx = last - abs(last - pos % (last * 2))
        if pose is None:
            return self.backgrounds[idx]
        with self.lock:
            return self._render(idx, pose)


if __name__ == "__main__":
    import time
    import soundfile as sf
    t = time.monotonic()
    engine = Avatar(Path("models").resolve())
    print("LiteAvatar", engine.device, "preload", round(time.monotonic() - t, 3))
    pcm, hz = sf.read("test-zh.wav", dtype="float32")
    assert hz == RATE
    for _ in range(2):
        t = time.monotonic()
        poses = engine.pose(pcm)
        a = time.monotonic()
        frames = [engine.frame(i, p) for i, p in enumerate(poses)]
        print("pose", poses.shape, "s", round(a - t, 3), "render fps", round(len(frames)/(time.monotonic()-a), 1))
    cv2.imwrite("test.jpg", np.hstack([engine.frame(0), engine.frame(0, poses[len(poses)//2]),
                                       engine.frame(0, poses[len(poses)//3])]))
    assert np.isfinite(poses).all() and np.max(np.std(poses, axis=0)) > 0.01
