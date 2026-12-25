"""Spatially bounded LiteAvatar composition for the installed sample.

Only the live lower-face prediction contributes within the feathered mask.
The rest of the performer is the source video, including the entire idle frame.
"""
import cv2
import numpy as np


def speech_mix(pcm, frames):
    """Crossfade only at true silence and the first/last video samples."""
    positions = np.linspace(0, max(0, len(pcm)-1), frames).round().astype(int)
    blocks = np.lib.stride_tricks.sliding_window_view(
        np.pad(np.asarray(pcm, dtype="f4"), (480, 480)), 960)[positions]
    rms = np.sqrt((blocks**2).mean(axis=1))
    local = np.max(np.lib.stride_tricks.sliding_window_view(np.pad(rms, 2), 5), axis=1)
    fade = np.minimum(np.arange(frames)+.5, frames-.5-np.arange(frames)) / 2.5
    energy = np.clip(local / max(.003, .035*np.max(rms)), 0., 1.)
    gain = np.minimum(fade, energy)
    return (gain*gain*(3.-2.*gain)).astype("f4")


def anchor(patch):
    """Register the mouth inside the official crop, with bounded movement."""
    h, w = patch.shape[:2]
    x1, x2 = int(.26*w), int(.74*w)
    y1, y2 = int(.31*h), int(.66*h)
    b, g, r = cv2.split(patch[y1:y2, x1:x2].astype("f4"))
    # A robust local colour contrast, restricted to the expected central patch.
    contrast = .6*r+.4*b-g
    weights = np.maximum(0., contrast - float(np.median(contrast)) - 6.)
    m = cv2.moments(weights)
    if m['m00'] < 20:
        return .50, .478
    cx = (x1 + m['m10']/m['m00'])/w
    cy = (y1 + m['m01']/m['m00'])/h
    return float(np.clip(cx, .455, .549)), float(np.clip(cy, .433, .53))


class FaceBlend:
    def __init__(self, patch):
        h, w = patch.shape[:2]
        cx, cy = anchor(patch)
        y, x = np.mgrid[:h, :w].astype("f4")
        dx, dy = (x/w-cx)/.344, y/h-cy
        dy /= np.where(dy < 0., .248, .458)
        r = np.sqrt(dx**2+dy**2)
        a = np.clip((1.-r)/.435, 0., 1.)
        self.alpha = (a*a*(3.-2.*a))[:, :, None]
        self.ring = ((r > .733) & (r < .887) & (np.abs(dx)<.91)).astype("uint8")

    def apply(self, source, prediction, gain=1.):
        if gain <= 0:
            return source
        h, w = source.shape[:2]
        generated = cv2.resize(prediction, (w, h), interpolation=cv2.INTER_CUBIC)
        # Estimate the tone difference using skin *outside* the central lips.
        # Clamp per-channel corrections to protect colour on vowels and teeth.
        reference = np.array(cv2.mean(source, self.ring)[:3], dtype="f4")
        neural = np.array(cv2.mean(generated, self.ring)[:3], dtype="f4")
        correction = np.clip(reference-neural, -6., 6.)
        sharp = cv2.addWeighted(generated, 1.31, cv2.GaussianBlur(generated, (5, 5), 1.1), -.31, 0.)
        diff = sharp.astype("f4") - source + correction
        # Explicit rounding makes fully transparent pixels byte-identical.
        return np.rint(source + self.alpha*(gain*diff)).clip(0, 255).astype("uint8")
