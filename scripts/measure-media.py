"""Test-only timestamps for synthetic speech. No changes to media pixels or audio."""
import asyncio
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "media"))
import service
from peer import Output

receive = Output.recv


async def observe(self):
    frame = await receive(self)
    peer = self.peer
    if self.kind == "video" and peer.turn and peer.turn != "demo" and not peer.closed:
        # The sender asks for its next frame after sending its previous one.
        # Read the previous frame's sender-report timestamp from pinned aiortc.
        # Chrome exposes that same RTP timestamp in requestVideoFrameCallback.
        # This timestamp isn't a browser clock, so use it only as a frame ID.
        mark = getattr(peer, "measurement_pending", None)
        if mark:
            stamp = getattr(peer.video_sender, "_RTCRtpSender__rtp_timestamp", None)
            if stamp is None:
                raise RuntimeError("Check sender-report adapter after updating aiortc")
            peer.send("pose_frame", turn=mark, rtp=stamp)
            peer.measurement_pending = None
        when = peer.origin + frame.time
        if (getattr(peer, "measurement_turn", None) != peer.turn and
                any(c.poses is not None and c.start <= when < c.end for c in peer.clips)):
            peer.measurement_turn = peer.measurement_pending = peer.turn
    if peer.turn != "demo" or peer.closed:
        return frame
    if self.kind == "audio":
        waveform = frame.to_ndarray().astype(np.float32) / 32768
        metric = np.sqrt(np.mean(waveform**2))
    else:
        pixels = frame.to_ndarray(format="bgr24")
        y = 330 if peer.engine_id == "lam_audio" else 264
        metric = np.mean(pixels[y-29:y+29, 193:305, 1])
    peer.send("measurement", track=self.kind, timeMs=round(frame.time * 1000, 2),
              value=round(float(metric), 6))
    return frame


Output.recv = observe
asyncio.run(service.main())
