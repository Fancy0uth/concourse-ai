"""One ephemeral local ASR job. Only a matching final VAD cut can use it."""
import asyncio
import time

import numpy as np

from speech import RATE, SpeechWindow


class EarlyDecode:
    """No delivery callback. The normal microphone/epoch path owns delivery."""

    def __init__(self, detector):
        self.window = SpeechWindow(detector)
        self.job = None
        self.timer = None
        self.key = None
        self.started = 0.
        self.attempted = False

    def clear(self):
        if self.timer:
            self.timer.cancel()
        if self.job:
            self.job.cancel()
        self.key = self.job = self.timer = None

    def dispose(self):
        self.clear()
        self.window = None

    @staticmethod
    async def _decode(recognize, pcm, names):
        try:
            return await asyncio.to_thread(recognize, pcm, *names)
        except Exception:
            return None  # the authoritative recognition path can retry

    def feed(self, samples, began, active, epoch, recognize, names, *, available):
        if not self.window:
            return
        if began:
            self.clear()
            self.attempted = False
        if self.window.feed(samples):
            self.clear()
        early = self.window.take()
        if (not active or not available or self.attempted or not early or
                self.window.ending != "vad" or not RATE // 2 < len(early[0]) <= 8 * RATE):
            return
        # Bound duplicate work during hesitation. Drop the tentative cut
        # even if the final detector never closes or the network stalls.
        self.attempted = True
        pcm = early[0]
        self.started = time.monotonic()
        self.key = (epoch, pcm)
        loop = asyncio.get_running_loop()
        self.job = loop.create_task(self._decode(recognize, pcm, names))
        self.timer = loop.call_later(.25, self.clear)

    def claim(self, pcm, epoch):
        if (self.key is None or self.key[0] != epoch or not self.job
                or time.monotonic() - self.started >= .25
                or self.key[1].dtype != pcm.dtype or not np.array_equal(self.key[1], pcm)):
            self.clear()
            return None
        job, self.job = self.job, None
        start = self.started
        self.clear()
        return job, start
