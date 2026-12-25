"""Lightweight speech gestures and anatomical controls for the original portrait.

The model's 52 weights are left intact. Prosody tracks contain no words or IDs,
only per-frame acoustic features from the assistant's 16 kHz outgoing audio.
All motion is indexed by the presentation clock, never by render-call count.
"""
from math import sin, cos, exp, floor
import numpy as np

NEUTRAL = np.zeros(52, np.float32)


def smooth(samples, width):
    radius = max(1, round(width * 2.7))
    x = np.arange(-radius, radius + 1, dtype="float32")
    kernel = np.exp(-.5 * (x/width)**2)
    return np.convolve(np.pad(samples, radius, mode="edge"), kernel / kernel.sum(), "valid")


def prosody(pcm, fps, rate):
    """Track energy, pitch and sparse phrase accents on the same clock as LAM."""
    count = max(1, round(len(pcm)*fps/rate))
    half = round(rate*.02)
    centers = np.minimum(len(pcm), np.rint((np.arange(count)+.5)*rate/fps).astype(int))
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(np.asarray(pcm, np.float32), (half, half)), 2*half)[centers]
    frames = windows - windows.mean(axis=1, keepdims=True)
    rms = np.sqrt(np.mean(frames*frames, axis=1))
    reference = max(float(np.percentile(rms, 90)), .012)
    loud = np.sqrt(np.clip((rms-.0015) / reference, 0., 1.1))
    # Autocorrelation of a 40 ms Hann window. Ignore weak and unvoiced frames.
    fft_size = 1 << (4*half-1).bit_length()
    spectra = np.fft.rfft(frames * np.hanning(2*half).astype("f4"), n=fft_size, axis=1)
    power = spectra.real**2 + spectra.imag**2
    corr = np.fft.irfft(power, n=fft_size, axis=1)
    first, last = round(rate/420), round(rate/78)
    lags = first + np.argmax(corr[:, first:last], axis=1)
    strength = corr[np.arange(count), lags] / np.maximum(corr[:, 0], 1e-8)
    voiced = (strength > .43) & (loud > .22) & (lags > first)
    relative = np.zeros(count, "f4")
    if voiced.sum() >= 3:
        relative[voiced] = np.log2(np.median(lags[voiced])/lags[voiced]).clip(-.52, .52)
    inflection = smooth(relative, 2.6) / np.maximum(smooth(voiced.astype("f4"), 2.6), .37)
    # Fast amplitude gates speaking only. A head movement needs an actual
    # onset, a refractory period and a smooth return through the rest pose.
    sustain = smooth(loud, 2.1)
    active = smooth(np.clip(loud*2., 0., 1.), 1.)
    attacks = np.maximum(0., sustain - np.pad(sustain, (4, 0))[:-4])
    attacks += .36 * np.maximum(0., inflection) * sustain
    beat = np.zeros(count, "f4")
    t = np.arange(count)
    previous = -fps
    for i in range(1, count-1):
        if i-previous < fps*.55 or attacks[i] < .155 or attacks[i] < max(attacks[i-1], attacks[i+1]):
            continue
        strength = min(.94, attacks[i]*1.8)
        beat += strength*(np.exp(-.5*((t-i-2.)/2.8)**2) - .47*np.exp(-.5*((t-i-7.)/3.8)**2))
        previous = i
    edge = np.minimum(1., np.minimum((t+.25)/3.1, (count-.75-t)/3.5))
    return (np.stack([active, sustain, inflection, beat], axis=-1) * edge[:, None]).astype("f4")


def unit(x):
    return min(1., max(0., float(x)))


def ease(x):
    t = unit(x)
    return t*t*(3.-2.*t)


def hash01(id_, salt):
    # Deterministic variation without sharing state across visitors.
    a = sin(7.71 * id_ + salt) * 1673.731
    return a - floor(a)


def blink_envelope(frame):
    # Variable 3–6 second intervals, rapid closure, slower lid reopening.
    block, local = divmod(frame, 133)
    d = local - (31 + round(50 * hash01(block, 13.1)))
    if d > 8 and hash01(block, 2.3) < .135:
        d -= 11
    return ease((d+2.65)/2.5) * (1.-ease((d-.42)/4.7))


def gaze(frame):
    block, local = divmod(frame, 53)
    k = ease((local-12.-26*hash01(block, 44.)) / 3.8)
    def target(i):
        amount = .65 if hash01(i, 8.) < .8 else 1.8
        return (.019*(2*hash01(i, 16.)-1)*amount, .011*(2*hash01(i, 4.)-1)*amount)
    a, b = target(block-1), target(block)
    return a[0]+k*(b[0]-a[0]), a[1]+k*(b[1]-a[1])


def controls(frame, pose, listening=0.):
    """Map ARKit ordering to bounded, left/right, head-local deformations."""
    v = pose if pose is not None else NEUTRAL
    active, sustain, pitch, beat = ((float(x) for x in v[52:56]) if len(v) >= 56 else
                                    (1., .38, 0., 0.) if pose is not None else (0., 0., 0., 0.))
    listen = unit(listening) * (1.-active)
    # Coarticulation. Lip compression may close a moving jaw on /b, p, m/.
    jaw, seal = float(v[24]), float(v[26])
    down, up = .5*(v[33]+v[34]), .5*(v[47]+v[48])
    press = unit(3.1*(v[35]+v[36])+2.2*(v[39]+v[40]))
    opening = unit((jaw-seal)*4.35 + .76*down + .53*up - .079 - .055*press) * active
    rounded = unit(4.64*v[37] + 3.2*v[31]) * active
    stretch = unit(3.4*(v[45]+v[46]) + 1.5*(v[43]+v[44])) * active
    smile = (.17 + .04*listen + stretch*.72 - .11*active - .09*rounded)
    lateral = ((v[38]-v[32])*3.85 + (v[25]-v[23])*1.3) * active
    t = frame / 30.
    side = sin(.87*t+.21)
    cheek = unit(1.9*(v[6]+v[7]) + 2.9*v[5] + .18*stretch) * active
    asym = (.15*side + 5.*(v[43]-v[44]) + 2.*(v[27]-v[28])) * (.35+.65*active)
    # Unequal breath periods avoid synchronising turns to a six-second loop.
    breath = .014*sin(1.53*t+.2*sin(.43*t)) + .0045*sin(2.72*t-.38)
    yaw = .057*sin(.823*t) + .032*sin(1.54*t+.3) + .053*side*sustain
    tilt = .022*sin(1.074*t+.82)-.011*cos(.67*t)+.013*side*sustain-.031*listen
    chin = .019*sin(1.76*t)-.009*cos(.78*t)-.021*opening+.058*beat-.046*pitch+.028*listen
    blink = blink_envelope(frame)
    gx, gy = gaze(frame)
    # Positive yaw moves the face to screen right. Counter-rotate both
    # irises toward the lens, and shorten excursions while listening.
    gx = gx*(1.-.45*listen) - .116*sin(yaw) + .0022*sin(2.7*t)
    gy = gy*(1.-.45*listen) + .108*sin(chin) + .0018*sin(1.87*t)
    lift = (.009*sin(1.32*t) + .018*sustain + .047*pitch + .019*beat +
            .016*listen - .007*blink + .041*v[2])
    skew = .007*sin(.83*t) + side*(.011*sustain + .017*listen)
    return {
        "mouth": (opening, rounded, smile, lateral),
        "muscle": (cheek, asym, press*active, active),
        "eyes": (max(blink, v[8]), max(blink**1.14, v[9]), gx, gy),
        "brows": (lift+skew+.045*v[3]-.035*v[0], lift-skew+.045*v[4]-.035*v[1]),
        "rotation": (chin, yaw, tilt),
        "breath": breath,
        "nod": -.014*beat+.007*sin(1.41*t)+.009*listen,
    }
